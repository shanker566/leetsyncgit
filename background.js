"use strict";

const LOG_PREFIX = "[LC-GH-Sync][background]";
const STORAGE_CONFIG_KEY = "githubConfig";
const STORAGE_PUSHED_KEY = "pushedSubmissionIds";
const MAX_STORED_SUBMISSION_IDS = 5000;
const GITHUB_API_BASE = "https://api.github.com";

const LANGUAGE_EXTENSIONS = {
  // Python
  python: "py",
  python3: "py",
  pythondata: "py",
  pandas: "py",
  // JVM
  java: "java",
  kotlin: "kt",
  scala: "scala",
  // C / C++ / C#
  cpp: "cpp",
  "c++": "cpp",
  c: "c",
  csharp: "cs",
  "c#": "cs",
  // JavaScript / TypeScript
  javascript: "js",
  js: "js",
  typescript: "ts",
  ts: "ts",
  // Systems
  golang: "go",
  go: "go",
  rust: "rs",
  swift: "swift",
  dart: "dart",
  // SQL dialects
  sql: "sql",
  mysql: "sql",
  mssql: "sql",
  "ms sql server": "sql",
  oraclesql: "sql",
  oracle: "sql",
  postgresql: "sql",
  postgres: "sql",
  // Scripting & functional
  ruby: "rb",
  php: "php",
  bash: "sh",
  shell: "sh",
  elixir: "ex",
  erlang: "erl",
  racket: "rkt",
  clojure: "clj",
  haskell: "hs",
  julia: "jl",
  lua: "lua",
  perl: "pl",
  r: "r",
};

// Serializes push jobs so files are never uploaded in parallel.
let pushQueue = Promise.resolve();

function log(...args) {
  console.log(LOG_PREFIX, ...args);
}

function warn(...args) {
  console.warn(LOG_PREFIX, ...args);
}

function error(...args) {
  console.error(LOG_PREFIX, ...args);
}

function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUtf8(base64) {
  const cleaned = base64.replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

function getFileExtension(langName, langVerboseName) {
  const primary = (langName || "").trim().toLowerCase();
  const secondary = (langVerboseName || "").trim().toLowerCase();

  if (primary && Object.prototype.hasOwnProperty.call(LANGUAGE_EXTENSIONS, primary)) {
    return LANGUAGE_EXTENSIONS[primary];
  }
  if (secondary && Object.prototype.hasOwnProperty.call(LANGUAGE_EXTENSIONS, secondary)) {
    return LANGUAGE_EXTENSIONS[secondary];
  }

  warn(`Unmapped language "${langName}" / "${langVerboseName}". Falling back to ".txt".`);
  return "txt";
}

function sanitizeDifficulty(difficulty) {
  const normalized = (difficulty || "").trim().toLowerCase();
  if (normalized === "easy") return "Easy";
  if (normalized === "medium") return "Medium";
  if (normalized === "hard") return "Hard";
  const safe = (difficulty || "Unknown").replace(/[^a-zA-Z0-9_-]/g, "");
  return safe || "Unknown";
}

function sanitizeSlug(slug, title) {
  const base = (slug || title || "problem").trim().toLowerCase();
  const cleaned = base.replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "problem";
}

function padProblemNumber(questionNumber) {
  const raw = String(questionNumber || "").trim();
  const digitsOnly = raw.replace(/\D/g, "");
  if (digitsOnly) {
    return digitsOnly.padStart(4, "0");
  }
  return raw.replace(/[^a-zA-Z0-9_-]/g, "").padStart(4, "0") || "0000";
}

function encodeRepoPath(repoPath) {
  return repoPath.split("/").map(encodeURIComponent).join("/");
}

function buildReadmeContent(payload) {
  const problemUrl = `https://leetcode.com/problems/${encodeURIComponent(payload.slug)}/`;
  const difficulty = sanitizeDifficulty(payload.difficulty);
  const description = payload.descriptionHtml.trim()
    ? payload.descriptionHtml.trim()
    : "_Problem description unavailable._";

  return [
    `# ${payload.questionNumber}. ${payload.title}`,
    "",
    `**Difficulty:** ${difficulty}  `,
    `**Link:** [${problemUrl}](${problemUrl})`,
    "",
    "---",
    "",
    description,
    "",
  ].join("\n");
}

function buildGitHubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

function setBadge(text, color, title) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
  if (title) {
    chrome.action.setTitle({ title });
  }
}

function setOkBadge(title) {
  setBadge("OK", "#16a34a", title || "LeetCode to GitHub Sync: Last upload succeeded");
}

function setErrBadge(title) {
  setBadge("ERR", "#dc2626", title || "LeetCode to GitHub Sync: Last upload failed (check logs)");
}

function getStorage(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (items) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(items);
    });
  });
}

function setStorage(data) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(data, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
}

async function getConfig() {
  const items = await getStorage([STORAGE_CONFIG_KEY]);
  const cfg = items[STORAGE_CONFIG_KEY] || {};
  return {
    username: (cfg.username || "").trim(),
    repo: (cfg.repo || "").trim(),
    branch: (cfg.branch || "").trim() || "main",
    token: (cfg.token || "").trim(),
  };
}

function validateConfig(cfg) {
  if (!cfg.username) return "GitHub username is missing. Configure it in extension settings.";
  if (!cfg.repo) return "GitHub repository name is missing. Configure it in extension settings.";
  if (!cfg.branch) return "GitHub branch name is missing. Configure it in extension settings.";
  if (!cfg.token) return "GitHub token is missing. Configure it in extension settings.";
  return null;
}

async function getPushedSubmissionIds() {
  const items = await getStorage([STORAGE_PUSHED_KEY]);
  const list = items[STORAGE_PUSHED_KEY];
  return Array.isArray(list) ? list.map(String) : [];
}

async function markSubmissionPushed(submissionId) {
  const list = await getPushedSubmissionIds();
  if (!list.includes(submissionId)) {
    list.push(submissionId);
    const trimmed =
      list.length > MAX_STORED_SUBMISSION_IDS
        ? list.slice(list.length - MAX_STORED_SUBMISSION_IDS)
        : list;
    await setStorage({ [STORAGE_PUSHED_KEY]: trimmed });
  }
}

function formatRateLimitDetails(response) {
  const resetHeader = response.headers.get("x-ratelimit-reset");
  if (!resetHeader) {
    return "GitHub API rate limit exceeded. Try again later.";
  }
  const resetEpochMs = Number.parseInt(resetHeader, 10) * 1000;
  if (!Number.isFinite(resetEpochMs)) {
    return "GitHub API rate limit exceeded. Try again later.";
  }
  const resetTime = new Date(resetEpochMs).toLocaleTimeString();
  return `GitHub API rate limit exceeded. Resets around ${resetTime}.`;
}

async function describeGitHubError(response, context) {
  let apiMessage = "";
  try {
    const body = await response.json();
    if (body && typeof body.message === "string") {
      apiMessage = body.message;
    }
  } catch {
    // Response may not be JSON.
  }

  const remaining = response.headers.get("x-ratelimit-remaining");

  if (response.status === 401) {
    return `${context}: Unauthorized (401). Your GitHub token is invalid or expired.`;
  }

  if (response.status === 403 && remaining === "0") {
    return `${context}: ${formatRateLimitDetails(response)}`;
  }

  if (response.status === 429) {
    return `${context}: ${formatRateLimitDetails(response)}`;
  }

  if (response.status === 403) {
    return `${context}: Forbidden (403). Ensure your fine-grained token has "Contents: Read and write" access to this repository.${apiMessage ? ` (${apiMessage})` : ""}`;
  }

  if (response.status === 404) {
    return `${context}: Not found (404). Check that the repository, branch, and token repository access are correct.${apiMessage ? ` (${apiMessage})` : ""}`;
  }

  if (response.status === 409) {
    return `${context}: Conflict (409). ${apiMessage || "The file SHA changed or the repository is empty."}`;
  }

  return `${context}: GitHub API error (HTTP ${response.status})${apiMessage ? ` - ${apiMessage}` : ""}`;
}

async function diagnoseNotFound(config) {
  const headers = buildGitHubHeaders(config.token);
  const owner = encodeURIComponent(config.username);
  const repo = encodeURIComponent(config.repo);

  try {
    const repoResp = await fetch(`${GITHUB_API_BASE}/repos/${owner}/${repo}`, {
      method: "GET",
      headers,
    });
    if (repoResp.status === 404) {
      return `Repository "${config.username}/${config.repo}" not found (404) or inaccessible with the provided token.`;
    }
    if (repoResp.status === 401) {
      return "Unauthorized (401): GitHub token is invalid or expired.";
    }
    if (!repoResp.ok) {
      return await describeGitHubError(repoResp, "Repository check");
    }

    const repoData = await repoResp.json();
    if (repoData.size === 0) {
      return `Repository "${config.username}/${config.repo}" appears to be empty. Create an initial commit (e.g., README) on branch "${config.branch}" first.`;
    }

    const branchResp = await fetch(
      `${GITHUB_API_BASE}/repos/${owner}/${repo}/branches/${encodeURIComponent(config.branch)}`,
      { method: "GET", headers }
    );
    if (branchResp.status === 404) {
      return `Branch "${config.branch}" not found in "${config.username}/${config.repo}".`;
    }
    if (!branchResp.ok) {
      return await describeGitHubError(branchResp, "Branch check");
    }
  } catch (err) {
    warn("Error during 404 diagnostic check:", err.message);
  }

  return `GitHub resource not found (404) for "${config.username}/${config.repo}" on branch "${config.branch}".`;
}

async function fetchExistingFile(config, repoPath) {
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(config.username)}/${encodeURIComponent(
    config.repo
  )}/contents/${encodeRepoPath(repoPath)}?ref=${encodeURIComponent(config.branch)}`;

  const response = await fetch(url, {
    method: "GET",
    headers: buildGitHubHeaders(config.token),
  });

  if (response.status === 404) {
    return { exists: false, sha: null, content: null };
  }

  if (!response.ok) {
    throw new Error(await describeGitHubError(response, `GET ${repoPath}`));
  }

  const data = await response.json();
  if (Array.isArray(data)) {
    throw new Error(`Expected file at "${repoPath}", but found a directory.`);
  }

  let decodedContent = null;
  if (data.encoding === "base64" && typeof data.content === "string") {
    decodedContent = base64ToUtf8(data.content);
  }

  return {
    exists: true,
    sha: data.sha || null,
    content: decodedContent,
  };
}

async function uploadFileIfChanged(config, repoPath, desiredContent, commitMessage) {
  log(`Checking existing file: ${repoPath}`);
  const existing = await fetchExistingFile(config, repoPath);

  if (existing.exists && existing.content !== null && existing.content === desiredContent) {
    log(`Unchanged, skipping commit for: ${repoPath}`);
    return { status: "skipped", path: repoPath };
  }

  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(config.username)}/${encodeURIComponent(
    config.repo
  )}/contents/${encodeRepoPath(repoPath)}`;

  const body = {
    message: commitMessage,
    content: utf8ToBase64(desiredContent),
    branch: config.branch,
  };
  if (existing.exists && existing.sha) {
    body.sha = existing.sha;
  }

  log(`${existing.exists ? "Updating" : "Creating"} file: ${repoPath}`);
  const response = await fetch(url, {
    method: "PUT",
    headers: {
      ...buildGitHubHeaders(config.token),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (response.status === 404) {
    const detailedMessage = await diagnoseNotFound(config);
    throw new Error(`PUT ${repoPath}: ${detailedMessage}`);
  }

  if (!response.ok) {
    throw new Error(await describeGitHubError(response, `PUT ${repoPath}`));
  }

  const result = await response.json();
  log(`Committed ${repoPath} (sha: ${result?.commit?.sha || "unknown"})`);
  return { status: existing.exists ? "updated" : "created", path: repoPath };
}

async function handlePushSubmission(payload) {
  const submissionId = String(payload?.submissionId || "").trim();
  if (!/^\d+$/.test(submissionId)) {
    throw new Error(`Invalid submission ID: "${submissionId}"`);
  }

  const pushedIds = await getPushedSubmissionIds();
  if (pushedIds.includes(submissionId)) {
    log(`Submission ${submissionId} already pushed; skipping.`);
    return { ok: true, skippedDuplicate: true, summary: "Already pushed previously." };
  }

  const config = await getConfig();
  const configError = validateConfig(config);
  if (configError) {
    throw new Error(configError);
  }

  const difficulty = sanitizeDifficulty(payload.difficulty);
  const paddedNumber = padProblemNumber(payload.questionNumber);
  const slug = sanitizeSlug(payload.slug, payload.title);
  const ext = getFileExtension(payload.langName, payload.langVerboseName);

  const folderPath = `${difficulty}/${paddedNumber}-${slug}`;
  const solutionPath = `${folderPath}/solution.${ext}`;
  const readmePath = `${folderPath}/README.md`;
  const commitMessage = `Add ${payload.questionNumber}. ${payload.title} (${payload.langVerboseName})`;

  log(`Starting sequential upload for submission ${submissionId} -> ${folderPath}`);

  // Upload strictly one file at a time.
  const solutionResult = await uploadFileIfChanged(
    config,
    solutionPath,
    payload.code,
    commitMessage
  );
  const readmeResult = await uploadFileIfChanged(
    config,
    readmePath,
    buildReadmeContent(payload),
    commitMessage
  );

  await markSubmissionPushed(submissionId);

  const summary = `${solutionPath}: ${solutionResult.status}, ${readmePath}: ${readmeResult.status}`;
  log(`Submission ${submissionId} complete (${summary}).`);
  setOkBadge(`LeetCode to GitHub Sync: OK (${payload.questionNumber}. ${payload.title})`);
  return { ok: true, summary };
}

function enqueuePush(payload) {
  const task = pushQueue.then(() => handlePushSubmission(payload));
  // Keep the queue alive even if an individual submission fails.
  pushQueue = task.catch(() => {});
  return task;
}

async function handleTestConnection(rawConfig) {
  const config = {
    username: (rawConfig?.username || "").trim(),
    repo: (rawConfig?.repo || "").trim(),
    branch: (rawConfig?.branch || "").trim() || "main",
    token: (rawConfig?.token || "").trim(),
  };

  const configError = validateConfig(config);
  if (configError) {
    return { ok: false, error: configError };
  }

  const headers = buildGitHubHeaders(config.token);
  const owner = encodeURIComponent(config.username);
  const repo = encodeURIComponent(config.repo);

  log(`Testing connection to ${config.username}/${config.repo} (branch: ${config.branch})...`);

  let repoResp;
  try {
    repoResp = await fetch(`${GITHUB_API_BASE}/repos/${owner}/${repo}`, {
      method: "GET",
      headers,
    });
  } catch (err) {
    return { ok: false, error: `Network error reaching GitHub API: ${err.message}` };
  }

  if (repoResp.status === 404) {
    return {
      ok: false,
      error: `Repository "${config.username}/${config.repo}" not found (404). Verify the username, repository name, and that your token has access to this repo.`,
    };
  }

  if (!repoResp.ok) {
    return { ok: false, error: await describeGitHubError(repoResp, "Repository check") };
  }

  const repoData = await repoResp.json();

  if (repoData.permissions && repoData.permissions.push === false) {
    return {
      ok: false,
      error: `Connected to "${config.username}/${config.repo}", but your token does not appear to have push/write permission.`,
    };
  }

  if (repoData.size === 0) {
    return {
      ok: false,
      error: `Repository "${config.username}/${config.repo}" exists, but it is empty. Initialize it with a README or initial commit on "${config.branch}" before syncing.`,
    };
  }

  let branchResp;
  try {
    branchResp = await fetch(
      `${GITHUB_API_BASE}/repos/${owner}/${repo}/branches/${encodeURIComponent(config.branch)}`,
      { method: "GET", headers }
    );
  } catch (err) {
    return { ok: false, error: `Network error checking branch: ${err.message}` };
  }

  if (branchResp.status === 404) {
    return {
      ok: false,
      error: `Repository "${config.username}/${config.repo}" is reachable, but branch "${config.branch}" was not found (404). Default branch is "${repoData.default_branch || "unknown"}".`,
    };
  }

  if (!branchResp.ok) {
    return { ok: false, error: await describeGitHubError(branchResp, "Branch check") };
  }

  log(`Connection test succeeded for ${config.username}/${config.repo} (${config.branch}).`);
  return {
    ok: true,
    message: `Connected to ${repoData.full_name} on branch "${config.branch}" (${repoData.private ? "private" : "public"} repository).`,
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") {
    return false;
  }

  if (message.type === "CHECK_SUBMISSION_PUSHED") {
    const submissionId = String(message.submissionId || "").trim();
    getPushedSubmissionIds()
      .then((list) => sendResponse({ pushed: list.includes(submissionId) }))
      .catch((err) => {
        warn("Failed to read pushed submission IDs:", err.message);
        sendResponse({ pushed: false });
      });
    return true;
  }

  if (message.type === "REPORT_ERROR") {
    const stage = message.payload?.stage || "unknown";
    const reason = message.payload?.message || "Unknown error";
    const submissionId = message.payload?.submissionId || "unknown";
    error(`Reported error [${stage}] for submission ${submissionId}: ${reason}`);
    setErrBadge(`LeetCode to GitHub Sync: Error (${stage})`);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "PUSH_SUBMISSION") {
    enqueuePush(message.payload)
      .then((result) => sendResponse(result))
      .catch((err) => {
        error(`GitHub sync failed: ${err.message}`);
        setErrBadge("LeetCode to GitHub Sync: GitHub upload failed (check console logs)");
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  if (message.type === "TEST_CONNECTION") {
    handleTestConnection(message.config)
      .then((result) => sendResponse(result))
      .catch((err) => {
        error(`Connection test error: ${err.message}`);
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  return false;
});

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

log("Service worker started.");
