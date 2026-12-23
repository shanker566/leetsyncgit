# LeetCode to GitHub Sync

A minimal Chrome extension (Manifest V3) built with plain HTML, CSS, and JavaScript that automatically commits your **Accepted** LeetCode submissions to a GitHub repository.

No frameworks, no build tools, no external libraries, and no backend server.

## Files

| File | Purpose |
| --- | --- |
| `manifest.json` | MV3 extension config (`storage` permission + `leetcode.com` / `api.github.com` host permissions) |
| `inject.js` | Runs in the `MAIN` world at `document_start`; wraps `fetch` and `XMLHttpRequest` to detect Accepted submissions and ignores Run Code results |
| `content.js` | Validates messages, calls `https://leetcode.com/graphql` (`submissionDetails`) with retries, and forwards the submission to the service worker |
| `background.js` | MV3 service worker that serializes uploads, checks SHA / content equality, encodes UTF-8 Base64 safely, commits via GitHub Contents API, and updates the icon badge (`OK` / `ERR`) |
| `options.html` | Settings UI (GitHub username, repo name, branch, token, Test connection) |
| `options.js` | Loads/saves settings in `chrome.storage.local` and runs connection tests |
| `README.md` | Setup, token creation, testing, and debugging guide |

## Repository Output Structure

Each accepted submission is saved under:

```text
<Difficulty>/<4-digit number>-<slug>/solution.<extension>
<Difficulty>/<4-digit number>-<slug>/README.md
```

Example:

```text
Easy/0001-two-sum/solution.py
Easy/0001-two-sum/README.md
```

Commit message format:

```text
Add 1. Two Sum (Python3)
```

---

## 1. Create the Target GitHub Repository

1. Create a new repository on GitHub (public or private), e.g., `leetcode-solutions`.
2. **Important:** Initialize it with at least one commit (check **Add a README file** when creating it) so the default branch (usually `main`) already exists.

---

## 2. Create a Fine-Grained GitHub Personal Access Token

Use a fine-grained token scoped strictly to your solutions repository:

1. Go to GitHub **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens**.
2. Click **Generate new token**.
3. Give it a name (e.g., `leetcode-sync`) and choose an expiration date.
4. Under **Repository access**, select **Only select repositories** and choose your `leetcode-solutions` repository.
5. Under **Permissions** → **Repository permissions**:
   - Find **Contents** and set it to **Read and write**.
   - Leave all other permissions as **No access**.
6. Click **Generate token** and copy the token (`github_pat_...`). You will only see it once.

> The token is stored only inside `chrome.storage.local` on your browser profile and is never hardcoded or logged to the console.

---

## 3. Load the Unpacked Extension in Chrome

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click **Load unpacked**.
4. Select this project folder (the folder containing `manifest.json`).
5. Pin **LeetCode to GitHub Sync** from the Extensions toolbar puzzle menu so you can easily see its `OK` / `ERR` badge.

---

## 4. Configure and Test

1. Click the extension icon (or open its **Details** → **Extension options** from `chrome://extensions`) to open `options.html`.
2. Fill in:
   - **GitHub Username**: your GitHub handle (e.g., `octocat`)
   - **Repository Name**: repo name only (e.g., `leetcode-solutions`)
   - **Branch**: usually `main`
   - **GitHub Personal Access Token**: your fine-grained token (`github_pat_...`)
3. Click **Save settings**.
4. Click **Test connection**.
   - You should see a green message: `Connected to <owner>/<repo> on branch "<branch>"...`.
   - If you get an error, check the troubleshooting section below.
5. Go to [LeetCode](https://leetcode.com/), make sure you are signed in, open a simple problem (e.g., **1. Two Sum**), and click **Submit** (note: **Run** code results are intentionally ignored).
6. When the submission returns **Accepted**:
   - Within a few seconds, the extension icon badge turns green with **`OK`**.
   - Check your GitHub repository for `<Difficulty>/<4-digit number>-<slug>/solution.<ext>` and `README.md`.
7. Submit the exact same code again (or refresh) — wait:
   - Submitting the exact same submission ID will never be pushed twice (tracked in `chrome.storage.local`).
   - Submitting a new accepted submission with identical code/README skips the redundant GitHub commit automatically.

---

## 5. Debugging & Logs

Because LeetCode's internal GraphQL/check endpoints are unofficial, every step logs clearly with a prefix:

- **`inject.js` & `content.js` logs**:
  1. Open DevTools on your `https://leetcode.com/...` tab (`F12` or `Ctrl+Shift+I`).
  2. Open the **Console** tab and filter for `LC-GH-Sync`.
  3. You will see:
     - `[LC-GH-Sync][inject]` — initialization, matched `/check/` responses, accepted submission detection, ignored Run Code results
     - `[LC-GH-Sync][content]` — received message, GraphQL retry attempts, payload sent to background worker
- **`background.js` (service worker) logs**:
  1. Open `chrome://extensions`.
  2. Find **LeetCode to GitHub Sync** and click the **service worker** link.
  3. Open **Console** and filter for `LC-GH-Sync`.
  4. You will see:
     - `[LC-GH-Sync][background]` — checking existing file SHA, creating/updating/skipping files, commit SHA, or detailed error messages

### Common Errors

| Symptom | Likely Cause & Fix |
| --- | --- |
| `401 Unauthorized` | Token is invalid, mistyped, revoked, or expired. Generate a new fine-grained token and update settings. |
| `403 Forbidden` | Token lacks **Contents: Read and write** permission on the selected repository. |
| `403` / `429` rate limit | GitHub API rate limit reached; wait until the reset time shown in the console log. |
| `404 Not Found` | Repository name, username, or branch is wrong, or the fine-grained token was not granted access to that repo. |
| Empty repository error | Repo has 0 commits yet; create an initial README commit on the configured branch. |
| Missing `csrftoken` / `401` on LeetCode | You are signed out of LeetCode or cookies are blocked. Sign in again and retry. |
| `ERR` badge after submitting | Check both the LeetCode tab Console and the extension service worker Console for the exact stage and HTTP status. |
| New LeetCode language saved as `.txt` | Add the language key/extension mapping to `LANGUAGE_EXTENSIONS` in `background.js`. |
"# leetsyncgit" 
