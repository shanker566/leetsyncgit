(() => {
  "use strict";

  const LOG_PREFIX = "[LC-GH-Sync][content]";
  const EXPECTED_ORIGIN = "https://leetcode.com";
  const MESSAGE_SOURCE = "lc-github-sync-inject";
  const MESSAGE_TYPE = "LC_SUBMISSION_ACCEPTED";
  const GRAPHQL_URL = "https://leetcode.com/graphql";
  const MAX_RETRIES = 5;
  const BASE_RETRY_DELAY_MS = 1200;

  const SUBMISSION_DETAILS_QUERY = `
    query submissionDetails($submissionId: Int!) {
      submissionDetails(submissionId: $submissionId) {
        code
        statusCode
        lang {
          name
          verboseName
        }
        question {
          questionId
          questionFrontendId
          title
          titleSlug
          difficulty
          content
        }
      }
    }
  `;

  const inFlightSubmissions = new Set();

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  function warn(...args) {
    console.warn(LOG_PREFIX, ...args);
  }

  function error(...args) {
    console.error(LOG_PREFIX, ...args);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function getCookie(name) {
    const prefix = `${name}=`;
    const parts = document.cookie.split(";");
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
    return "";
  }

  function sendRuntimeMessage(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(response);
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  async function reportLeetCodeError(submissionId, reason) {
    try {
      await sendRuntimeMessage({
        type: "REPORT_ERROR",
        payload: {
          stage: "leetcode_graphql",
          submissionId,
          message: reason,
        },
      });
    } catch (err) {
      warn("Failed to notify background script of error:", err.message);
    }
  }

  async function fetchSubmissionDetailsOnce(submissionId) {
    const numericId = Number.parseInt(submissionId, 10);
    if (!Number.isSafeInteger(numericId) || numericId <= 0) {
      const fatalError = new Error(`Invalid submission ID: ${submissionId}`);
      fatalError.nonRetryable = true;
      throw fatalError;
    }

    const csrfToken = getCookie("csrftoken");
    if (!csrfToken) {
      const authError = new Error("Missing csrftoken cookie. Make sure you are signed in to LeetCode.");
      authError.nonRetryable = true;
      throw authError;
    }

    const response = await fetch(GRAPHQL_URL, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "x-csrftoken": csrfToken,
      },
      body: JSON.stringify({
        query: SUBMISSION_DETAILS_QUERY,
        variables: { submissionId: numericId },
        operationName: "submissionDetails",
      }),
    });

    if (response.status === 401 || response.status === 403) {
      const err = new Error(
        `LeetCode GraphQL authentication failed (HTTP ${response.status}). Check that you are logged in.`
      );
      err.nonRetryable = true;
      throw err;
    }

    if (response.status === 429) {
      const retryAfterSec = Number.parseInt(response.headers.get("retry-after") || "", 10);
      const err = new Error("LeetCode GraphQL rate limit hit (HTTP 429).");
      err.retryAfterMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 5000;
      throw err;
    }

    if (!response.ok) {
      const err = new Error(`LeetCode GraphQL request failed (HTTP ${response.status}).`);
      err.nonRetryable = response.status >= 400 && response.status < 500;
      throw err;
    }

    const json = await response.json();

    if (Array.isArray(json.errors) && json.errors.length > 0) {
      const firstMsg = json.errors.map((e) => e.message).join("; ");
      throw new Error(`LeetCode GraphQL returned errors: ${firstMsg}`);
    }

    const details = json?.data?.submissionDetails;
    if (!details) {
      throw new Error("submissionDetails is not ready yet (returned null).");
    }

    if (typeof details.code !== "string" || details.code.length === 0) {
      throw new Error("Submission code is not ready yet.");
    }

    if (!details.question || !details.question.titleSlug || !details.question.title) {
      throw new Error("Question metadata is not ready yet.");
    }

    return details;
  }

  async function fetchSubmissionDetailsWithRetry(submissionId) {
    let lastError = null;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        log(`Fetching submissionDetails for ${submissionId} (attempt ${attempt}/${MAX_RETRIES})...`);
        const details = await fetchSubmissionDetailsOnce(submissionId);
        log(`Fetched submissionDetails for ${submissionId}: ${details.question.questionFrontendId || details.question.questionId}. ${details.question.title}`);
        return details;
      } catch (err) {
        lastError = err;
        warn(`Attempt ${attempt}/${MAX_RETRIES} failed for submission ${submissionId}: ${err.message}`);

        if (err.nonRetryable || attempt === MAX_RETRIES) {
          break;
        }

        const delayMs = err.retryAfterMs || BASE_RETRY_DELAY_MS * attempt;
        log(`Retrying submission ${submissionId} in ${delayMs}ms...`);
        await sleep(delayMs);
      }
    }

    throw lastError || new Error("Failed to fetch submission details after retries.");
  }

  async function processAcceptedSubmission(submissionId) {
    if (inFlightSubmissions.has(submissionId)) {
      log(`Submission ${submissionId} is already being processed; ignoring duplicate.`);
      return;
    }
    inFlightSubmissions.add(submissionId);

    try {
      // Pre-check with background script so we avoid redundant GraphQL calls if already pushed.
      try {
        const check = await sendRuntimeMessage({
          type: "CHECK_SUBMISSION_PUSHED",
          submissionId,
        });
        if (check?.pushed) {
          log(`Submission ${submissionId} was already pushed to GitHub; skipping.`);
          return;
        }
      } catch (err) {
        warn("Could not pre-check pushed status (continuing):", err.message);
      }

      const details = await fetchSubmissionDetailsWithRetry(submissionId);

      // LeetCode statusCode 10 indicates Accepted.
      if (details.statusCode !== undefined && details.statusCode !== null && details.statusCode !== 10) {
        log(`Submission ${submissionId} has statusCode ${details.statusCode} (not Accepted); ignoring.`);
        return;
      }

      const questionNumber = String(
        details.question.questionFrontendId || details.question.questionId || ""
      ).trim();
      if (!questionNumber) {
        throw new Error("Missing problem number in LeetCode response.");
      }

      const payload = {
        submissionId,
        code: details.code,
        langName: details.lang?.name || "",
        langVerboseName: details.lang?.verboseName || details.lang?.name || "Unknown",
        questionNumber,
        title: details.question.title,
        slug: details.question.titleSlug,
        difficulty: details.question.difficulty || "Unknown",
        descriptionHtml: typeof details.question.content === "string" ? details.question.content : "",
      };

      log(`Sending submission ${submissionId} to background worker for GitHub upload...`);
      const result = await sendRuntimeMessage({
        type: "PUSH_SUBMISSION",
        payload,
      });

      if (result?.ok) {
        log(`Submission ${submissionId} finished: ${result.summary}`);
      } else {
        error(`Submission ${submissionId} upload failed: ${result?.error || "Unknown error"}`);
      }
    } catch (err) {
      error(`Failed to process submission ${submissionId}: ${err.message}`);
      await reportLeetCodeError(submissionId, err.message);
    } finally {
      inFlightSubmissions.delete(submissionId);
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) {
      return;
    }
    if (event.origin !== EXPECTED_ORIGIN) {
      return;
    }

    const data = event.data;
    if (!data || typeof data !== "object") {
      return;
    }
    if (data.source !== MESSAGE_SOURCE || data.type !== MESSAGE_TYPE) {
      return;
    }

    const submissionId = typeof data.submissionId === "string" ? data.submissionId.trim() : "";
    if (!/^\d+$/.test(submissionId)) {
      warn("Ignored message with invalid submissionId:", data.submissionId);
      return;
    }

    log(`Received accepted submission message for ID ${submissionId}.`);
    void processAcceptedSubmission(submissionId);
  });

  log("Content script ready and listening for accepted submissions.");
})();
