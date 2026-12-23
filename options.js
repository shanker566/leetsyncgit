(() => {
  "use strict";

  const STORAGE_CONFIG_KEY = "githubConfig";
  const STORAGE_PUSHED_KEY = "pushedSubmissionIds";

  const form = document.getElementById("settings-form");
  const repoLinkInput = document.getElementById("repo-link");
  const branchInput = document.getElementById("branch");
  const tokenInput = document.getElementById("token");
  const toggleTokenBtn = document.getElementById("toggle-token-btn");
  const saveBtn = document.getElementById("save-btn");
  const testBtn = document.getElementById("test-btn");
  const statusEl = document.getElementById("status");
  const syncedCountEl = document.getElementById("synced-count");

  function parseRepoLink(link) {
    const match = link.trim().match(
      /^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:)([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i
    );
    return match ? { owner: match[1], repo: match[2] } : null;
  }

  function showStatus(kind, message) {
    statusEl.className = `status visible ${kind}`;
    statusEl.textContent = message;
  }

  function readFormValues() {
    const parsed = parseRepoLink(repoLinkInput.value);
    if (!parsed) {
      return { error: "Invalid GitHub repository link" };
    }

    const branch = branchInput.value.trim() || "main";
    const token = tokenInput.value.trim();

    if (!branch) return { error: "Please enter a branch name." };
    if (!token) return { error: "Please enter your GitHub personal access token." };

    return {
      values: {
        username: parsed.owner,
        repo: parsed.repo,
        branch,
        token,
      },
    };
  }

  function loadSettings() {
    chrome.storage.local.get([STORAGE_CONFIG_KEY, STORAGE_PUSHED_KEY], (items) => {
      if (chrome.runtime.lastError) {
        showStatus("error", `Failed to load settings: ${chrome.runtime.lastError.message}`);
        return;
      }

      const cfg = items[STORAGE_CONFIG_KEY] || {};
      repoLinkInput.value =
        cfg.username && cfg.repo ? `https://github.com/${cfg.username}/${cfg.repo}` : "";
      branchInput.value = cfg.branch || "main";
      tokenInput.value = cfg.token || "";

      const pushed = Array.isArray(items[STORAGE_PUSHED_KEY]) ? items[STORAGE_PUSHED_KEY] : [];
      syncedCountEl.textContent = `Synced submissions: ${pushed.length}`;
    });
  }

  function saveSettings(event) {
    event.preventDefault();
    const result = readFormValues();
    if (result.error) {
      showStatus("error", result.error);
      return;
    }

    const { values } = result;
    saveBtn.disabled = true;
    chrome.storage.local.set({ [STORAGE_CONFIG_KEY]: values }, () => {
      saveBtn.disabled = false;
      if (chrome.runtime.lastError) {
        showStatus("error", `Failed to save settings: ${chrome.runtime.lastError.message}`);
        return;
      }
      branchInput.value = values.branch;
      showStatus("success", "Settings saved to chrome.storage.local.");
    });
  }

  function testConnection() {
    const result = readFormValues();
    if (result.error) {
      showStatus("error", result.error);
      return;
    }

    testBtn.disabled = true;
    showStatus("info", "Testing connection to GitHub...");

    chrome.runtime.sendMessage(
      { type: "TEST_CONNECTION", config: result.values },
      (response) => {
        testBtn.disabled = false;
        if (chrome.runtime.lastError) {
          showStatus("error", `Extension error: ${chrome.runtime.lastError.message}`);
          return;
        }
        if (response?.ok) {
          showStatus("success", response.message || "Connection succeeded.");
        } else {
          showStatus("error", response?.error || "Connection test failed.");
        }
      }
    );
  }

  toggleTokenBtn.addEventListener("click", () => {
    const isHidden = tokenInput.type === "password";
    tokenInput.type = isHidden ? "text" : "password";
    toggleTokenBtn.textContent = isHidden ? "Hide" : "Show";
  });

  form.addEventListener("submit", saveSettings);
  testBtn.addEventListener("click", testConnection);

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes[STORAGE_PUSHED_KEY]) {
      const updated = changes[STORAGE_PUSHED_KEY].newValue;
      const count = Array.isArray(updated) ? updated.length : 0;
      syncedCountEl.textContent = `Synced submissions: ${count}`;
    }
  });

  document.addEventListener("DOMContentLoaded", loadSettings);
})();
