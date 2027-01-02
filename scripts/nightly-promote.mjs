#!/usr/bin/env node
// Nightly promote workflow engine: dev -> master (merge commit + owner bypass),
// CI monitoring, automated OpenCode hotfix loop (max 2 attempts), and master -> dev back-merge.
// Zero external dependencies; all external I/O is injectable via `deps` for deterministic testing.

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_SOURCE_BRANCH = 'dev';
export const DEFAULT_TARGET_BRANCH = 'master';
export const DEFAULT_POLL_INTERVAL_MS = 3 * 60 * 1000; // 3 minutes
export const DEFAULT_CI_TIMEOUT_MS = 60 * 60 * 1000; // 60 minutes
export const DEFAULT_CI_APPEAR_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
export const DEFAULT_MAX_HOTFIX_ATTEMPTS = 2;
export const DEFAULT_AGENT_MODEL = 'opencode-go/deepseek-v4.1-flash';
export const SELF_WORKFLOW_PATH = '.github/workflows/nightly-promote.yml';
export const DEFAULT_REQUIRED_WORKFLOWS = ['.github/workflows/release.yml'];
export const DEFAULT_PR_REQUIRED_WORKFLOWS = ['.github/workflows/quality-gates.yml'];
export const MAX_LOG_CHARS = 50_000;

const GREEN_CONCLUSIONS = new Set(['success', 'skipped', 'neutral']);
const PROTECTED_BRANCHES = new Set(['master', 'main', 'dev']);
const STRIPPED_AGENT_ENV_KEYS = new Set([
  'PROMOTE_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GIT_ASKPASS',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
]);

export function formatDateUtc(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function buildHotfixBranchName(dateStr, attempt) {
  return attempt <= 1 ? `hotfix/nightly-${dateStr}` : `hotfix/nightly-${dateStr}-${attempt}`;
}

export function assertHotfixBranch(branchName) {
  if (typeof branchName !== 'string' || !branchName.startsWith('hotfix/nightly-')) {
    throw new Error(`Refusing non-hotfix branch "${branchName}". Agent work must stay on hotfix/nightly-*.`);
  }
  if (PROTECTED_BRANCHES.has(branchName)) {
    throw new Error(`Refusing to push directly to protected branch "${branchName}".`);
  }
}

/**
 * Build a sanitized environment for the opencode agent:
 * strips all GitHub/promote tokens so the agent cannot push directly to master or abuse PATs.
 */
export function buildAgentEnv(baseEnv = process.env, opencodeApiKey = baseEnv.OPENCODE_API_KEY) {
  const sanitized = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (STRIPPED_AGENT_ENV_KEYS.has(key)) continue;
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(key)) continue;
    sanitized[key] = value;
  }
  if (opencodeApiKey) {
    sanitized.OPENCODE_API_KEY = opencodeApiKey;
  }
  sanitized.CI = '1';
  return sanitized;
}

export function truncateLog(text, maxChars = MAX_LOG_CHARS) {
  const raw = String(text ?? '');
  if (raw.length <= maxChars) return raw;
  const omitted = raw.length - maxChars;
  return `[... truncated ${omitted} leading characters ...]\n${raw.slice(raw.length - maxChars)}`;
}

export function classifyWorkflowRuns(
  runs,
  selfWorkflowPath = SELF_WORKFLOW_PATH,
  requiredWorkflows = [],
) {
  const relevantRuns = (runs ?? []).filter(
    (run) => run && run.path !== selfWorkflowPath && run.name !== 'Nightly Promote dev -> master',
  );
  const missingRequiredWorkflows = requiredWorkflows.filter(
    (requiredPath) => !relevantRuns.some((run) => run.path === requiredPath),
  );
  if (relevantRuns.length === 0) {
    return { status: 'none', relevantRuns: [], pendingRuns: [], failedRuns: [], missingRequiredWorkflows };
  }
  const pendingRuns = relevantRuns.filter((run) => run.status !== 'completed');
  if (pendingRuns.length > 0) {
    return { status: 'pending', relevantRuns, pendingRuns, failedRuns: [], missingRequiredWorkflows };
  }
  const failedRuns = relevantRuns.filter((run) => !GREEN_CONCLUSIONS.has(run.conclusion));
  if (failedRuns.length > 0) {
    return { status: 'failure', relevantRuns, pendingRuns: [], failedRuns, missingRequiredWorkflows };
  }
  if (missingRequiredWorkflows.length > 0) {
    return {
      status: 'missing_required',
      relevantRuns,
      pendingRuns: [],
      failedRuns: [],
      missingRequiredWorkflows,
    };
  }
  return { status: 'success', relevantRuns, pendingRuns: [], failedRuns: [], missingRequiredWorkflows: [] };
}

function hasCompletedFailureConclusion(ciResult) {
  return (
    ciResult?.reason === 'ci_failed' &&
    Array.isArray(ciResult.failedRuns) &&
    ciResult.failedRuns.some((run) => run && run.status === 'completed' && run.conclusion === 'failure')
  );
}

export function buildHotfixPrompt({
  repo,
  targetBranch,
  hotfixBranch,
  mergeSha,
  attempt,
  maxAttempts,
  failedRuns,
  failedLogs,
}) {
  const runSummary = failedRuns
    .map((run) => `- ${run.name || run.path || `Run #${run.id}`} (conclusion: ${run.conclusion ?? run.status}): ${run.html_url || run.url || run.id}`)
    .join('\n');

  return [
    `You are an automated CI hotfix agent for ${repo}.`,
    `Nightly promote merged dev into ${targetBranch} (commit ${mergeSha}), and CI failed on ${targetBranch}.`,
    `This is hotfix attempt ${attempt} of ${maxAttempts}, running on branch "${hotfixBranch}".`,
    '',
    '## Failed workflow runs',
    runSummary || '(no run metadata)',
    '',
    '## Failed job logs (`gh run view --log-failed`)',
    '```text',
    truncateLog(failedLogs || '(no failed logs captured)'),
    '```',
    '',
    '## Your task',
    '1. Read `AGENTS.md` and follow repository rules.',
    '2. Identify the root cause of the CI failure from the logs above.',
    '3. Apply the minimal, clean fix in the repository.',
    '4. Verify your fix locally by running `pnpm typecheck`, `pnpm lint:ts`, and `pnpm test` (plus any relevant build/check).',
    '5. Do NOT run `git push`, do NOT switch to `master` or `dev`, and do NOT open a PR yourself — the harness will commit your changes on `' + hotfixBranch + '` and open a PR into `' + targetBranch + '`.',
  ].join('\n');
}

export function buildFailureIssueBody({
  repo,
  sourceBranch,
  targetBranch,
  initialMergeSha,
  attempts,
  lastFailedRuns,
  lastFailedLogs,
  summary,
}) {
  const attemptLines = attempts.map(
    (entry) =>
      `- Attempt ${entry.attempt} (\`${entry.branch}\`): ${entry.outcome}${entry.prUrl ? ` (${entry.prUrl})` : ''}${entry.reason ? ` — ${entry.reason}` : ''}`,
  );
  const runLines = (lastFailedRuns ?? []).map(
    (run) => `- ${run.name || run.path || `Run #${run.id}`}: ${run.conclusion ?? run.status} — ${run.html_url || run.url || run.id}`,
  );
  const headline =
    summary ||
    `Automated nightly promote (\`${sourceBranch}\` → \`${targetBranch}\`) failed CI on \`${targetBranch}\`, and all ${attempts.length} automated hotfix attempt(s) were exhausted.`;

  return [
    headline,
    '',
    `- **Repository:** \`${repo}\``,
    `- **Initial promote merge SHA:** \`${initialMergeSha}\``,
    '',
    '## Hotfix attempts',
    attemptLines.length > 0 ? attemptLines.join('\n') : '- None recorded',
    '',
    '## Latest failed workflow runs',
    runLines.length > 0 ? runLines.join('\n') : '- None recorded',
    '',
    '<details>',
    '<summary>Latest failed job logs (truncated)</summary>',
    '',
    '```text',
    truncateLog(lastFailedLogs || '(no failed logs captured)', 30_000),
    '```',
    '',
    '</details>',
  ].join('\n');
}

export async function waitForCi(
  {
    sha,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    ciTimeoutMs = DEFAULT_CI_TIMEOUT_MS,
    ciAppearTimeoutMs = DEFAULT_CI_APPEAR_TIMEOUT_MS,
    selfWorkflowPath = SELF_WORKFLOW_PATH,
    requiredWorkflows = [],
  },
  deps,
) {
  const startedAt = deps.now().getTime();
  let lastRuns = [];
  let lastPending = [];

  while (true) {
    const runs = await deps.listWorkflowRunsForSha(sha);
    const classified = classifyWorkflowRuns(runs, selfWorkflowPath, requiredWorkflows);
    lastRuns = classified.relevantRuns;
    lastPending = classified.pendingRuns;

    const elapsed = deps.now().getTime() - startedAt;

    if (classified.status === 'success') {
      deps.log(`[ci] All ${classified.relevantRuns.length} workflow run(s) for ${sha.slice(0, 7)} succeeded.`);
      return { ok: true, runs: classified.relevantRuns, noWorkflowsTriggered: false };
    }

    if (classified.status === 'failure') {
      deps.log(
        `[ci] Detected ${classified.failedRuns.length} failed workflow run(s) for ${sha.slice(0, 7)}: ` +
          classified.failedRuns.map((r) => `${r.name || r.id}=${r.conclusion}`).join(', '),
      );
      return {
        ok: false,
        reason: 'ci_failed',
        runs: classified.relevantRuns,
        failedRuns: classified.failedRuns,
      };
    }

    if (classified.status === 'none' || classified.status === 'missing_required') {
      if (elapsed >= ciAppearTimeoutMs) {
        if (classified.status === 'none') {
          deps.log(
            `[ci] No workflow runs appeared for ${sha.slice(0, 7)} within ${Math.round(ciAppearTimeoutMs / 1000)}s; failing.`,
          );
          return {
            ok: false,
            reason: 'ci_no_runs',
            runs: [],
            failedRuns: [],
            missingRequiredWorkflows: classified.missingRequiredWorkflows,
          };
        }
        deps.log(
          `[ci] Required workflow(s) [${classified.missingRequiredWorkflows.join(', ')}] did not appear for ${sha.slice(0, 7)} within ${Math.round(ciAppearTimeoutMs / 1000)}s; failing.`,
        );
        return {
          ok: false,
          reason: 'ci_missing_required',
          runs: classified.relevantRuns,
          failedRuns: [],
          missingRequiredWorkflows: classified.missingRequiredWorkflows,
        };
      }
      const waitMs = Math.min(pollIntervalMs, 15_000, Math.max(0, ciAppearTimeoutMs - elapsed));
      deps.log(`[ci] Waiting for workflow runs to appear for ${sha.slice(0, 7)} (${Math.round(elapsed / 1000)}s elapsed)...`);
      await deps.sleep(waitMs);
      continue;
    }

    // status === 'pending'
    if (elapsed >= ciTimeoutMs) {
      deps.log(`[ci] Timed out after ${Math.round(elapsed / 1000)}s waiting for CI on ${sha.slice(0, 7)}.`);
      return {
        ok: false,
        reason: 'ci_timeout',
        runs: lastRuns,
        failedRuns: lastPending,
      };
    }

    const waitMs = Math.min(pollIntervalMs, Math.max(0, ciTimeoutMs - elapsed));
    deps.log(
      `[ci] ${classified.pendingRuns.length}/${classified.relevantRuns.length} workflow run(s) still running for ${sha.slice(0, 7)}; polling again in ${Math.round(waitMs / 1000)}s...`,
    );
    await deps.sleep(waitMs);
  }
}

async function collectFailedLogs(failedRuns, deps) {
  const chunks = [];
  for (const run of failedRuns) {
    if (!run || !run.id) continue;
    try {
      const logText = await deps.getFailedRunLogs(run.id);
      chunks.push(`=== ${run.name || run.path || `Run #${run.id}`} (id=${run.id}) ===\n${logText}`);
    } catch (error) {
      chunks.push(
        `=== ${run.name || run.path || `Run #${run.id}`} (id=${run.id}) ===\nFailed to fetch logs: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return chunks.join('\n\n');
}

async function ensureOpenPr({ base, head, title, body }, deps) {
  let pr = await deps.findOpenPr(base, head);
  if (pr) {
    deps.log(`[pr] Reusing existing open PR #${pr.number} (${head} -> ${base}).`);
  } else {
    pr = await deps.createPr({ base, head, title, body });
    deps.log(`[pr] Created PR #${pr.number} (${head} -> ${base}): ${pr.url || ''}`);
  }
  return pr;
}

async function mergeOpenPr(pr, base, deps) {
  const mergeResult = await deps.mergePr(pr.number, { method: 'merge', admin: true });
  const mergeSha = mergeResult?.mergeSha || (await deps.getBranchHeadSha(base));
  deps.log(`[pr] Merged PR #${pr.number} into ${base} (merge commit ${mergeSha.slice(0, 7)}).`);
  return mergeSha;
}

async function createAndMergePr({ base, head, title, body }, deps) {
  const pr = await ensureOpenPr({ base, head, title, body }, deps);
  const mergeSha = await mergeOpenPr(pr, base, deps);
  return { pr, mergeSha };
}

export async function runNightlyPromote(options, deps) {
  const {
    repo = 'fenazemax/partyVibeIDE',
    sourceBranch = DEFAULT_SOURCE_BRANCH,
    targetBranch = DEFAULT_TARGET_BRANCH,
    dryRun = false,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    ciTimeoutMs = DEFAULT_CI_TIMEOUT_MS,
    ciAppearTimeoutMs = DEFAULT_CI_APPEAR_TIMEOUT_MS,
    maxHotfixAttempts = DEFAULT_MAX_HOTFIX_ATTEMPTS,
    agentModel = DEFAULT_AGENT_MODEL,
    requiredWorkflows = DEFAULT_REQUIRED_WORKFLOWS,
    prRequiredWorkflows = DEFAULT_PR_REQUIRED_WORKFLOWS,
  } = options;

  const dateStr = formatDateUtc(deps.now());
  deps.log(`[promote] Comparing ${targetBranch}...${sourceBranch} in ${repo} (dryRun=${dryRun}).`);

  const comparison = await deps.compareBranches(targetBranch, sourceBranch);
  const aheadBy = Number(comparison?.aheadBy ?? 0);

  if (aheadBy <= 0) {
    deps.log(`[promote] No new commits in ${sourceBranch} relative to ${targetBranch}. Exiting.`);
    return { status: 'no-op', reason: 'no_new_commits', aheadBy: 0 };
  }

  deps.log(`[promote] Found ${aheadBy} new commit(s) in ${sourceBranch} ahead of ${targetBranch}.`);

  if (dryRun) {
    deps.log(`[promote] Dry-run enabled: skipping PR creation, merge, CI polling, and hotfix loop.`);
    return { status: 'dry-run', aheadBy };
  }

  // Step 3: Create PR dev -> master and merge with merge commit + admin bypass.
  const { pr: promotePr, mergeSha: initialMergeSha } = await createAndMergePr(
    {
      base: targetBranch,
      head: sourceBranch,
      title: `chore(release): nightly promote ${sourceBranch} -> ${targetBranch} (${dateStr})`,
      body: `Automated nightly promote of \`${sourceBranch}\` into \`${targetBranch}\` (${aheadBy} commit(s)).`,
    },
    deps,
  );

  // Step 4: Poll CI on master.
  let currentSha = initialMergeSha;
  let ciResult = await waitForCi(
    { sha: currentSha, pollIntervalMs, ciTimeoutMs, ciAppearTimeoutMs, requiredWorkflows },
    deps,
  );

  // Step 5: All green on initial promote.
  if (ciResult.ok) {
    deps.log(`[promote] Nightly promote succeeded cleanly on ${targetBranch} (${currentSha.slice(0, 7)}).`);
    return {
      status: 'promoted',
      aheadBy,
      prNumber: promotePr.number,
      mergeSha: currentSha,
    };
  }

  // Step 6 & 7: Hotfix loop (max 2 attempts) — only for completed runs with conclusion === 'failure'.
  const attempts = [];
  let lastFailedRuns = ciResult.failedRuns ?? [];
  let lastFailedLogs = '';

  if (hasCompletedFailureConclusion(ciResult)) {
    for (let attempt = 1; attempt <= maxHotfixAttempts; attempt += 1) {
      const hotfixBranch = buildHotfixBranchName(dateStr, attempt);
      assertHotfixBranch(hotfixBranch);

      deps.log(`[hotfix] Starting hotfix attempt ${attempt}/${maxHotfixAttempts} on branch ${hotfixBranch}...`);
      lastFailedLogs = await collectFailedLogs(lastFailedRuns, deps);

      await deps.prepareHotfixBranch(hotfixBranch, currentSha);

      const prompt = buildHotfixPrompt({
        repo,
        targetBranch,
        hotfixBranch,
        mergeSha: currentSha,
        attempt,
        maxAttempts: maxHotfixAttempts,
        failedRuns: lastFailedRuns,
        failedLogs: lastFailedLogs,
      });

      const agentResult = await deps.runAgent({ prompt, model: agentModel, hotfixBranch });
      deps.log(`[hotfix] Agent finished attempt ${attempt} with exitCode=${agentResult?.exitCode ?? 'unknown'}.`);

      if (agentResult?.exitCode !== 0) {
        deps.log(
          `[hotfix] Agent exited with non-zero code (${agentResult?.exitCode ?? 'unknown'}); marking attempt ${attempt} as failed without pushing or merging.`,
        );
        attempts.push({
          attempt,
          branch: hotfixBranch,
          outcome: 'agent_failed',
          reason: `agent exitCode=${agentResult?.exitCode ?? 'unknown'}`,
        });
        continue;
      }

      const pushResult = await deps.commitAndPushHotfix({
        branchName: hotfixBranch,
        baseSha: currentSha,
        commitMessage: `fix(ci): nightly hotfix attempt ${attempt} (${dateStr})`,
      });

      if (!pushResult?.pushed) {
        deps.log(`[hotfix] Attempt ${attempt} produced no changes to push.`);
        attempts.push({
          attempt,
          branch: hotfixBranch,
          outcome: 'no_changes',
          reason: `agent exitCode=${agentResult?.exitCode ?? 'unknown'}`,
        });
        continue;
      }

      const hotfixPr = await ensureOpenPr(
        {
          base: targetBranch,
          head: hotfixBranch,
          title: `fix(ci): nightly hotfix ${dateStr} (attempt ${attempt})`,
          body: [
            `Automated hotfix generated by OpenCode (\`${agentModel}\`) after CI failure on \`${targetBranch}\` (${currentSha.slice(0, 7)}).`,
            '',
            `Attempt ${attempt} of ${maxHotfixAttempts}.`,
          ].join('\n'),
        },
        deps,
      );

      const hotfixHeadSha = pushResult.headSha || (await deps.getBranchHeadSha(hotfixBranch));
      deps.log(`[hotfix] Waiting for CI on hotfix PR #${hotfixPr.number} (${hotfixHeadSha.slice(0, 7)}) before merging...`);
      const prCiResult = await waitForCi(
        {
          sha: hotfixHeadSha,
          pollIntervalMs,
          ciTimeoutMs,
          ciAppearTimeoutMs,
          requiredWorkflows: prRequiredWorkflows,
        },
        deps,
      );

      if (!prCiResult.ok) {
        deps.log(
          `[hotfix] Hotfix PR #${hotfixPr.number} CI did not pass (${prCiResult.reason}); refusing to merge.`,
        );
        attempts.push({
          attempt,
          branch: hotfixBranch,
          outcome: `pr_${prCiResult.reason || 'ci_failed'}`,
          prNumber: hotfixPr.number,
          prUrl: hotfixPr.url,
        });
        if (hasCompletedFailureConclusion(prCiResult)) {
          lastFailedRuns = prCiResult.failedRuns ?? lastFailedRuns;
          continue;
        }
        ciResult = prCiResult;
        lastFailedRuns = prCiResult.failedRuns ?? lastFailedRuns;
        break;
      }

      const hotfixMergeSha = await mergeOpenPr(hotfixPr, targetBranch, deps);
      currentSha = hotfixMergeSha;
      ciResult = await waitForCi(
        { sha: currentSha, pollIntervalMs, ciTimeoutMs, ciAppearTimeoutMs, requiredWorkflows },
        deps,
      );

      if (ciResult.ok) {
        attempts.push({
          attempt,
          branch: hotfixBranch,
          outcome: 'ci_passed',
          prNumber: hotfixPr.number,
          prUrl: hotfixPr.url,
          mergeSha: currentSha,
        });

        // Step 8: Back-merge master -> dev so branches stay in sync.
        deps.log(`[back-merge] Hotfix passed CI; opening back-merge PR ${targetBranch} -> ${sourceBranch}...`);
        const { pr: backMergePr, mergeSha: backMergeSha } = await createAndMergePr(
          {
            base: sourceBranch,
            head: targetBranch,
            title: `chore(release): back-merge ${targetBranch} -> ${sourceBranch} after nightly hotfix (${dateStr})`,
            body: `Syncs hotfix PR #${hotfixPr.number} (\`${hotfixBranch}\`) back into \`${sourceBranch}\`.`,
          },
          deps,
        );

        return {
          status: 'hotfixed',
          aheadBy,
          prNumber: promotePr.number,
          mergeSha: currentSha,
          attempts,
          backMergePrNumber: backMergePr.number,
          backMergeSha,
        };
      }

      lastFailedRuns = ciResult.failedRuns ?? [];
      attempts.push({
        attempt,
        branch: hotfixBranch,
        outcome: ciResult.reason || 'ci_failed',
        prNumber: hotfixPr.number,
        prUrl: hotfixPr.url,
        mergeSha: currentSha,
      });

      if (!hasCompletedFailureConclusion(ciResult)) {
        break;
      }
    }
  } else {
    deps.log(`[promote] Skipping hotfix agent because CI result "${ciResult.reason}" is not a completed failure.`);
  }

  // Open bug issue with details and logs.
  const timeoutMinutes = Math.max(1, Math.round(ciTimeoutMs / 60_000));
  const appearSeconds = Math.round(ciAppearTimeoutMs / 1000);
  let issueTitle;
  let issueSummary;

  if (ciResult.reason === 'ci_timeout') {
    issueTitle = `Nightly promote CI timed out after ${timeoutMinutes} minutes (${dateStr})`;
    issueSummary = `Automated nightly promote (\`${sourceBranch}\` → \`${targetBranch}\`) did not finish CI on \`${targetBranch}\` within ${timeoutMinutes} minutes. Hotfix agent was not launched because CI may still be running.`;
    lastFailedLogs = `CI timed out after ${timeoutMinutes} minutes (${Math.round(ciTimeoutMs / 1000)}s) while waiting for runs to finish.`;
  } else if (ciResult.reason === 'ci_no_runs' || ciResult.reason === 'ci_missing_required') {
    const missing = (ciResult.missingRequiredWorkflows ?? []).join(', ');
    issueTitle = `Nightly promote CI did not start on ${targetBranch} (${dateStr})`;
    issueSummary =
      ciResult.reason === 'ci_missing_required'
        ? `Automated nightly promote (\`${sourceBranch}\` → \`${targetBranch}\`) did not trigger required workflow(s) (${missing}) within ${appearSeconds}s. Hotfix agent was not launched.`
        : `Automated nightly promote (\`${sourceBranch}\` → \`${targetBranch}\`) triggered no CI workflow runs within ${appearSeconds}s. Hotfix agent was not launched.`;
    lastFailedLogs =
      ciResult.reason === 'ci_missing_required'
        ? `Required workflow(s) did not appear for ${currentSha} within ${appearSeconds}s: ${missing}`
        : `No CI workflow runs appeared for ${currentSha} within ${appearSeconds}s.`;
  } else if (attempts.length === 0) {
    if (lastFailedRuns.length > 0) {
      lastFailedLogs = await collectFailedLogs(lastFailedRuns, deps);
    }
    issueTitle = `Nightly promote CI ended without failure conclusion on ${targetBranch} (${dateStr})`;
    issueSummary = `Automated nightly promote (\`${sourceBranch}\` → \`${targetBranch}\`) ended with non-failure CI conclusion(s); hotfix agent was not launched.`;
  } else {
    if (lastFailedRuns.length > 0) {
      lastFailedLogs = await collectFailedLogs(lastFailedRuns, deps);
    }
    issueTitle = `Nightly promote CI failed after ${maxHotfixAttempts} hotfix attempts (${dateStr})`;
  }

  const issueBody = buildFailureIssueBody({
    repo,
    sourceBranch,
    targetBranch,
    initialMergeSha,
    attempts,
    lastFailedRuns,
    lastFailedLogs,
    summary: issueSummary,
  });

  const issue = await deps.createIssue({
    title: issueTitle,
    body: issueBody,
    labels: ['bug'],
  });

  deps.log(`[promote] Nightly promote failed (${ciResult.reason || 'ci_failed'}). Opened issue: ${issue?.url || issue?.number || 'created'}`);

  return {
    status: 'failed',
    reason: ciResult.reason || 'ci_failed',
    aheadBy,
    prNumber: promotePr.number,
    initialMergeSha,
    mergeSha: currentSha,
    attempts,
    issueUrl: issue?.url ?? null,
  };
}

function makeGitAuthHeader(token) {
  const encoded = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
  return `AUTHORIZATION: basic ${encoded}`;
}

export function createDefaultDeps({ repo, token, opencodeApiKey, cwd = process.cwd(), targetBranch = DEFAULT_TARGET_BRANCH }) {
  const gh = (args) => {
    const env = { ...process.env };
    if (token) env.GH_TOKEN = token;
    return execFileSync('gh', args, {
      cwd,
      env,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  };

  const git = (args, { auth = false } = {}) => {
    const finalArgs = auth && token
      ? ['-c', `http.https://github.com/.extraheader=${makeGitAuthHeader(token)}`, ...args]
      : args;
    return execFileSync('git', finalArgs, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  };

  return {
    now: () => new Date(),
    sleep: (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms)),
    log: (msg) => console.log(msg),

    async compareBranches(base, head) {
      const raw = gh(['api', `repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`]);
      const parsed = JSON.parse(raw);
      return {
        aheadBy: parsed.ahead_by ?? 0,
        behindBy: parsed.behind_by ?? 0,
        status: parsed.status ?? 'unknown',
      };
    },

    async findOpenPr(base, head) {
      const raw = gh([
        'pr',
        'list',
        '--repo',
        repo,
        '--base',
        base,
        '--head',
        head,
        '--state',
        'open',
        '--json',
        'number,url',
      ]);
      const list = JSON.parse(raw || '[]');
      return list.length > 0 ? list[0] : null;
    },

    async createPr({ base, head, title, body }) {
      const url = gh([
        'pr',
        'create',
        '--repo',
        repo,
        '--base',
        base,
        '--head',
        head,
        '--title',
        title,
        '--body',
        body,
      ]);
      const match = url.match(/\/pull\/(\d+)/);
      if (match) {
        return { number: Number(match[1]), url };
      }
      const listed = await this.findOpenPr(base, head);
      if (!listed) throw new Error(`Created PR (${head} -> ${base}) but could not resolve PR number from "${url}".`);
      return listed;
    },

    async mergePr(prNumber) {
      gh(['pr', 'merge', String(prNumber), '--repo', repo, '--merge', '--admin']);
      try {
        const raw = gh(['pr', 'view', String(prNumber), '--repo', repo, '--json', 'mergeCommit']);
        const parsed = JSON.parse(raw || '{}');
        return { mergeSha: parsed?.mergeCommit?.oid ?? null };
      } catch {
        return { mergeSha: null };
      }
    },

    async getBranchHeadSha(branch) {
      return gh(['api', `repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`, '--jq', '.object.sha']);
    },

    async listWorkflowRunsForSha(sha) {
      const raw = gh(['api', `repos/${repo}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=50`]);
      const parsed = JSON.parse(raw || '{}');
      return Array.isArray(parsed.workflow_runs) ? parsed.workflow_runs : [];
    },

    async getFailedRunLogs(runId) {
      return gh(['run', 'view', String(runId), '--repo', repo, '--log-failed']);
    },

    async prepareHotfixBranch(branchName, baseSha) {
      assertHotfixBranch(branchName);
      git(['fetch', '--no-tags', 'origin', targetBranch], { auth: true });
      git(['checkout', '--force', '-B', branchName, baseSha]);
      git(['reset', '--hard', baseSha]);
      git(['clean', '-fd']);
    },

    async runAgent({ prompt, model }) {
      if (!opencodeApiKey) {
        throw new Error('Missing OPENCODE_API_KEY secret required for OpenCode hotfix agent.');
      }
      const bin = process.platform === 'win32' ? 'opencode.cmd' : 'opencode';
      const result = spawnSync(
        bin,
        ['run', '--standalone', '--auto', '--archived', '--model', model, prompt],
        {
          cwd,
          env: buildAgentEnv(process.env, opencodeApiKey),
          encoding: 'utf8',
          stdio: 'inherit',
        },
      );
      if (result.error) {
        throw result.error;
      }
      return { exitCode: result.status ?? 1 };
    },

    async commitAndPushHotfix({ branchName, baseSha, commitMessage }) {
      assertHotfixBranch(branchName);
      const currentBranch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
      if (currentBranch !== branchName) {
        throw new Error(`Expected agent to remain on "${branchName}", but HEAD is on "${currentBranch}". Refusing to push.`);
      }

      const dirty = git(['status', '--porcelain']);
      if (dirty) {
        git(['add', '-A']);
        git([
          '-c',
          'user.name=PartyVibe Nightly Bot',
          '-c',
          'user.email=nightly-bot@partyvibe.local',
          'commit',
          '-m',
          commitMessage,
        ]);
      }

      const count = Number(git(['rev-list', '--count', `${baseSha}..HEAD`]));
      if (!Number.isFinite(count) || count <= 0) {
        return { pushed: false, commitCount: 0, headSha: baseSha };
      }

      git(['push', '--force-with-lease', 'origin', `HEAD:refs/heads/${branchName}`], { auth: true });
      const headSha = git(['rev-parse', 'HEAD']);
      return { pushed: true, commitCount: count, headSha };
    },

    async createIssue({ title, body, labels = ['bug'] }) {
      const args = ['issue', 'create', '--repo', repo, '--title', title, '--body', body];
      for (const label of labels) {
        args.push('--label', label);
      }
      const url = gh(args);
      return { url };
    },
  };
}

export function parseCliArgs(argv, env = process.env) {
  const envRequiredWorkflows = env.REQUIRED_WORKFLOWS
    ? env.REQUIRED_WORKFLOWS.split(',').map((entry) => entry.trim()).filter(Boolean)
    : [...DEFAULT_REQUIRED_WORKFLOWS];
  const envPrRequiredWorkflows = env.PR_REQUIRED_WORKFLOWS
    ? env.PR_REQUIRED_WORKFLOWS.split(',').map((entry) => entry.trim()).filter(Boolean)
    : [...DEFAULT_PR_REQUIRED_WORKFLOWS];
  const options = {
    repo: env.GITHUB_REPOSITORY || 'fenazemax/partyVibeIDE',
    sourceBranch: DEFAULT_SOURCE_BRANCH,
    targetBranch: DEFAULT_TARGET_BRANCH,
    dryRun: env.DRY_RUN === 'true' || env.DRY_RUN === '1',
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    ciTimeoutMs: DEFAULT_CI_TIMEOUT_MS,
    ciAppearTimeoutMs: DEFAULT_CI_APPEAR_TIMEOUT_MS,
    maxHotfixAttempts: DEFAULT_MAX_HOTFIX_ATTEMPTS,
    agentModel: env.OPENCODE_MODEL || DEFAULT_AGENT_MODEL,
    requiredWorkflows: envRequiredWorkflows,
    prRequiredWorkflows: envPrRequiredWorkflows,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--repo') options.repo = argv[++i];
    else if (arg === '--source') options.sourceBranch = argv[++i];
    else if (arg === '--target') options.targetBranch = argv[++i];
    else if (arg === '--poll-interval-ms') options.pollIntervalMs = Number(argv[++i]);
    else if (arg === '--ci-timeout-ms') options.ciTimeoutMs = Number(argv[++i]);
    else if (arg === '--ci-appear-timeout-ms') options.ciAppearTimeoutMs = Number(argv[++i]);
    else if (arg === '--max-hotfix-attempts') options.maxHotfixAttempts = Number(argv[++i]);
    else if (arg === '--model') options.agentModel = argv[++i];
    else if (arg === '--required-workflows') {
      options.requiredWorkflows = String(argv[++i] ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
    } else if (arg === '--pr-required-workflows') {
      options.prRequiredWorkflows = String(argv[++i] ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
    } else throw new Error(`Unknown CLI argument: ${arg}`);
  }
  return options;
}

function writeStepSummary(result, env = process.env) {
  if (!env.GITHUB_STEP_SUMMARY) return;
  const lines = [
    `## Nightly Promote Result: \`${result.status}\``,
    '',
    `- Ahead commits: ${result.aheadBy ?? 0}`,
  ];
  if (result.reason) lines.push(`- Reason: \`${result.reason}\``);
  if (result.prNumber) lines.push(`- Promote PR: #${result.prNumber}`);
  if (result.mergeSha) lines.push(`- Target HEAD SHA: \`${result.mergeSha}\``);
  if (result.backMergePrNumber) lines.push(`- Back-merge PR: #${result.backMergePrNumber}`);
  if (result.issueUrl) lines.push(`- Failure issue: ${result.issueUrl}`);
  appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  const promoteToken = process.env.PROMOTE_TOKEN || '';
  const fallbackToken = process.env.GITHUB_TOKEN || '';

  if (!options.dryRun && !promoteToken) {
    throw new Error(
      'Missing PROMOTE_TOKEN secret. Merging with GITHUB_TOKEN will not trigger release.yml or bypass branch protection.',
    );
  }

  const token = promoteToken || fallbackToken;
  const deps = createDefaultDeps({
    repo: options.repo,
    token,
    opencodeApiKey: process.env.OPENCODE_API_KEY || '',
    targetBranch: options.targetBranch,
  });

  const result = await runNightlyPromote(options, deps);
  writeStepSummary(result);

  if (result.status === 'failed') {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`nightly-promote: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
