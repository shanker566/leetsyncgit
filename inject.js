(() => {
  "use strict";

  const LOG_PREFIX = "[LC-GH-Sync][inject]";
  const MESSAGE_SOURCE = "lc-github-sync-inject";
  const MESSAGE_TYPE = "LC_SUBMISSION_ACCEPTED";
  const CHECK_PATH_REGEX = /^\/submissions\/detail\/(\d+)\/(?:v2\/)?check\/?$/;

  // Guard against accidental double injection.
  if (window.__lcGhSyncInjected) {
    return;
  }
  window.__lcGhSyncInjected = true;

  const reportedSubmissionIds = new Set();

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  function warn(...args) {
    console.warn(LOG_PREFIX, ...args);
  }

  function extractSubmissionId(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") {
      return null;
    }

    // Explicitly ignore Run Code endpoints.
    if (rawUrl.includes("interpret_solution") || rawUrl.includes("runcode_")) {
      return null;
    }

    try {
      const parsed = new URL(rawUrl, window.location.href);
      if (parsed.origin !== window.location.origin) {
        return null;
      }

      const match = parsed.pathname.match(CHECK_PATH_REGEX);
      return match ? match[1] : null;
    } catch {
      return null;
    }
  }

  function handleCheckPayload(data, urlSubmissionId, transport) {
    try {
      if (!data || typeof data !== "object") {
        return;
      }

      // Ignore Run Code payloads if LeetCode ever tags them.
      if (data.is_test === true) {
        log(`Ignored test/run-code result via ${transport} for ID ${urlSubmissionId}`);
        return;
      }

      if (data.state !== "SUCCESS") {
        return;
      }

      const rawPayloadId =
        data.submission_id !== undefined && data.submission_id !== null
          ? String(data.submission_id)
          : urlSubmissionId;

      if (!/^\d+$/.test(rawPayloadId)) {
        log(`Ignored non-submission (likely Run Code) result via ${transport}: ${rawPayloadId}`);
        return;
      }

      if (data.status_msg !== "Accepted") {
        log(`Submission ${rawPayloadId} finished with status "${data.status_msg}" via ${transport}; ignoring.`);
        return;
      }

      if (reportedSubmissionIds.has(rawPayloadId)) {
        log(`Submission ${rawPayloadId} already reported in this tab; skipping duplicate message.`);
        return;
      }

      reportedSubmissionIds.add(rawPayloadId);
      log(`Accepted submission detected via ${transport}: ${rawPayloadId}`);

      window.postMessage(
        {
          source: MESSAGE_SOURCE,
          type: MESSAGE_TYPE,
          submissionId: rawPayloadId,
          timestamp: Date.now(),
        },
        window.location.origin
      );
    } catch (err) {
      warn("Error while processing submission check payload:", err);
    }
  }

  // Wrap window.fetch without delaying or breaking LeetCode's requests.
  if (typeof window.fetch === "function") {
    const originalFetch = window.fetch;

    window.fetch = function (...args) {
      let requestUrl = "";
      try {
        const input = args[0];
        if (typeof input === "string") {
          requestUrl = input;
        } else if (input instanceof URL) {
          requestUrl = input.href;
        } else if (input && typeof input.url === "string") {
          requestUrl = input.url;
        }
      } catch {
        // Leave requestUrl empty and never disrupt the request.
      }

      const fetchPromise = originalFetch.apply(this, args);

      try {
        const matchedSubmissionId = extractSubmissionId(requestUrl);
        if (matchedSubmissionId) {
          fetchPromise.then(
            (response) => {
              try {
                if (!response || !response.ok) {
                  return;
                }
                const cloned = response.clone();
                cloned
                  .json()
                  .then((data) => handleCheckPayload(data, matchedSubmissionId, "fetch"))
                  .catch(() => {
                    // Ignore non-JSON or aborted response clones.
                  });
              } catch (err) {
                warn("Could not clone fetch response:", err);
              }
            },
            () => {
              // Original rejection is propagated directly to LeetCode.
            }
          );
        }
      } catch (err) {
        warn("Unexpected error in fetch wrapper:", err);
      }

      return fetchPromise;
    };
  }

  // Wrap XMLHttpRequest without delaying or breaking LeetCode's requests.
  if (typeof window.XMLHttpRequest === "function") {
    const xhrUrls = new WeakMap();
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      try {
        xhrUrls.set(this, typeof url === "string" ? url : String(url || ""));
      } catch {
        // Never interrupt XHR.open.
      }
      return originalOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.send = function (...args) {
      try {
        const requestUrl = xhrUrls.get(this) || "";
        const matchedSubmissionId = extractSubmissionId(requestUrl);

        if (matchedSubmissionId) {
          this.addEventListener(
            "load",
            function () {
              try {
                if (this.status < 200 || this.status >= 300) {
                  return;
                }

                let data = null;
                if (this.responseType === "" || this.responseType === "text") {
                  if (typeof this.responseText === "string" && this.responseText.trim()) {
                    data = JSON.parse(this.responseText);
                  }
                } else if (this.responseType === "json") {
                  data = this.response;
                }

                if (data) {
                  handleCheckPayload(data, matchedSubmissionId, "xhr");
                }
              } catch {
                // Ignore JSON parsing errors or inaccessible responseText.
              }
            },
            { once: true }
          );
        }
      } catch (err) {
        warn("Unexpected error in XMLHttpRequest wrapper:", err);
      }

      return originalSend.apply(this, args);
    };
  }

  log("Initialized fetch and XMLHttpRequest listeners.");
})();
