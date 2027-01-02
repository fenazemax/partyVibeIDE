# GitHub Actions Workflows

## `nightly-promote.yml`

Automatically promotes `dev` into `master` every day at **16:00 UTC (21:00 Asia/Yekaterinburg)** and runs an automated OpenCode hotfix loop if CI fails on `master`.

### Flow

1. Compares `dev` against `master`. If there are no new commits, exits cleanly (`no-op`).
2. In `dry_run: true` mode (via `workflow_dispatch`), logs the ahead commit count and exits without creating PRs, merging, or invoking the agent.
3. Opens (or reuses) a PR `dev → master` and merges it using a **merge commit** (`--merge --admin`, never squash) so `dev` history is preserved.
4. Polls CI runs on `master` (including `release.yml`) every 3 minutes for up to 60 minutes.
5. If CI fails, creates branch `hotfix/nightly-<YYYY-MM-DD>` (and `-2` on the second attempt), fetches failed job logs (`gh run view --log-failed`), and runs OpenCode with model `opencode-go/deepseek-v4.1-flash`.
   - The agent runs with a sanitized environment: `PROMOTE_TOKEN`, `GH_TOKEN`, and `GITHUB_TOKEN` are stripped, and `actions/checkout` uses `persist-credentials: false`, so the agent can never push directly to `master`.
   - The harness commits and pushes only `hotfix/nightly-*`, opens a PR into `master`, merges via owner bypass, and re-polls CI.
6. After a successful hotfix, opens and merges a back-merge PR `master → dev` (merge commit) so branches do not diverge.
7. After **2 failed hotfix attempts**, stops, skips back-merge, and opens a GitHub issue labeled `bug` with the failed run links and logs.

### Required Repository Secrets

Configure these under **Settings → Secrets and variables → Actions**:

| Secret | Purpose |
| :--- | :--- |
| `PROMOTE_TOKEN` | Owner Personal Access Token (PAT) with bypass rights on `master` and `dev`. Required because pushes/merges made with the default `GITHUB_TOKEN` do **not** trigger downstream workflows such as `release.yml`. |
| `OPENCODE_API_KEY` | API key for **OpenCode Go** (`opencode-go`), passed only to the headless `opencode run --standalone --auto --archived --model opencode-go/deepseek-v4.1-flash` hotfix step. |

### Local Testing

```bash
node --test scripts/nightly-promote.test.mjs
```
