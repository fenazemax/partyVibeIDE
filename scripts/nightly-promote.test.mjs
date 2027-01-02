import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  DEFAULT_AGENT_MODEL,
  DEFAULT_PR_REQUIRED_WORKFLOWS,
  DEFAULT_REQUIRED_WORKFLOWS,
  assertHotfixBranch,
  buildAgentEnv,
  buildFailureIssueBody,
  buildHotfixBranchName,
  buildHotfixPrompt,
  classifyWorkflowRuns,
  createDefaultDeps,
  parseCliArgs,
  runNightlyPromote,
  truncateLog,
  waitForCi,
} from './nightly-promote.mjs';

function createFakeClock(startIso = '2027-01-02T16:00:00.000Z') {
  let currentMs = Date.parse(startIso);
  return {
    now: () => new Date(currentMs),
    sleep: async (ms) => {
      currentMs += Math.max(0, ms);
    },
  };
}

function createMockDeps(overrides = {}) {
  const clock = createFakeClock();
  const calls = [];
  let nextPrNumber = 100;
  let shaCounter = 1;

  const base = {
    now: clock.now,
    sleep: async (ms) => {
      calls.push({ type: 'sleep', ms });
      await clock.sleep(ms);
    },
    log: (msg) => calls.push({ type: 'log', msg }),
    compareBranches: async (baseBranch, headBranch) => {
      calls.push({ type: 'compareBranches', baseBranch, headBranch });
      return { aheadBy: 3, behindBy: 0, status: 'ahead' };
    },
    findOpenPr: async (baseBranch, headBranch) => {
      calls.push({ type: 'findOpenPr', baseBranch, headBranch });
      return null;
    },
    createPr: async ({ base: baseBranch, head, title, body }) => {
      const number = nextPrNumber++;
      const pr = { number, url: `https://github.com/fenazemax/partyVibeIDE/pull/${number}` };
      calls.push({ type: 'createPr', base: baseBranch, head, title, body, pr });
      return pr;
    },
    mergePr: async (prNumber, opts) => {
      const mergeSha = `sha${String(shaCounter++).padStart(37, '0')}`;
      calls.push({ type: 'mergePr', prNumber, opts, mergeSha });
      return { mergeSha };
    },
    getBranchHeadSha: async (branch) => {
      calls.push({ type: 'getBranchHeadSha', branch });
      return 'deadbeef00000000000000000000000000000000';
    },
    listWorkflowRunsForSha: async (sha) => {
      calls.push({ type: 'listWorkflowRunsForSha', sha });
      return [
        {
          id: 501,
          name: 'Build & Release PartyVibeIDE',
          path: '.github/workflows/release.yml',
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/fenazemax/partyVibeIDE/actions/runs/501',
        },
      ];
    },
    getFailedRunLogs: async (runId) => {
      calls.push({ type: 'getFailedRunLogs', runId });
      return `Error in run ${runId}: AssertionError: expected 1 to equal 2`;
    },
    prepareHotfixBranch: async (branchName, baseSha) => {
      calls.push({ type: 'prepareHotfixBranch', branchName, baseSha });
    },
    runAgent: async ({ prompt, model, hotfixBranch }) => {
      calls.push({ type: 'runAgent', prompt, model, hotfixBranch });
      return { exitCode: 0 };
    },
    commitAndPushHotfix: async ({ branchName, baseSha, commitMessage }) => {
      calls.push({ type: 'commitAndPushHotfix', branchName, baseSha, commitMessage });
      return { pushed: true, commitCount: 1, headSha: 'hotfixsha000000000000000000000000000001a' };
    },
    createIssue: async ({ title, body, labels }) => {
      const issue = { url: 'https://github.com/fenazemax/partyVibeIDE/issues/999' };
      calls.push({ type: 'createIssue', title, body, labels, issue });
      return issue;
    },
  };

  return { deps: { ...base, ...overrides }, calls };
}

test('no new commits in dev relative to master exits early without creating PR or merging', async () => {
  const { deps, calls } = createMockDeps({
    compareBranches: async (baseBranch, headBranch) => {
      calls.push({ type: 'compareBranches', baseBranch, headBranch });
      return { aheadBy: 0, behindBy: 0, status: 'identical' };
    },
  });

  const result = await runNightlyPromote({ dryRun: false }, deps);
  assert.equal(result.status, 'no-op');
  assert.equal(result.reason, 'no_new_commits');
  assert.equal(calls.filter((c) => c.type === 'createPr').length, 0);
  assert.equal(calls.filter((c) => c.type === 'mergePr').length, 0);
  assert.equal(calls.filter((c) => c.type === 'runAgent').length, 0);
});

test('dry_run compares branches and never creates PRs, merges, or runs agent', async () => {
  const { deps, calls } = createMockDeps();

  const result = await runNightlyPromote({ dryRun: true }, deps);
  assert.equal(result.status, 'dry-run');
  assert.equal(result.aheadBy, 3);
  assert.equal(calls.filter((c) => c.type === 'createPr').length, 0);
  assert.equal(calls.filter((c) => c.type === 'mergePr').length, 0);
  assert.equal(calls.filter((c) => c.type === 'runAgent').length, 0);
  assert.equal(calls.filter((c) => c.type === 'createIssue').length, 0);
});

test('successful promote merges via merge commit + admin bypass, polls CI, and finishes without hotfix', async () => {
  let pollCount = 0;
  const { deps, calls } = createMockDeps({
    listWorkflowRunsForSha: async (sha) => {
      pollCount += 1;
      calls.push({ type: 'listWorkflowRunsForSha', sha, pollCount });
      if (pollCount === 1) {
        return []; // not registered yet
      }
      if (pollCount === 2) {
        return [
          {
            id: 701,
            name: 'Build & Release PartyVibeIDE',
            path: '.github/workflows/release.yml',
            status: 'in_progress',
            conclusion: null,
          },
        ];
      }
      return [
        {
          id: 701,
          name: 'Build & Release PartyVibeIDE',
          path: '.github/workflows/release.yml',
          status: 'completed',
          conclusion: 'success',
        },
        {
          id: 702,
          name: 'Nightly Promote dev -> master',
          path: '.github/workflows/nightly-promote.yml',
          status: 'in_progress',
          conclusion: null,
        },
      ];
    },
  });

  const result = await runNightlyPromote(
    { dryRun: false, pollIntervalMs: 180_000, ciTimeoutMs: 3_600_000 },
    deps,
  );

  assert.equal(result.status, 'promoted');
  assert.equal(result.prNumber, 100);
  assert.equal(pollCount, 3);

  const createdPrs = calls.filter((c) => c.type === 'createPr');
  assert.equal(createdPrs.length, 1);
  assert.equal(createdPrs[0].base, 'master');
  assert.equal(createdPrs[0].head, 'dev');

  const merges = calls.filter((c) => c.type === 'mergePr');
  assert.equal(merges.length, 1);
  assert.deepEqual(merges[0].opts, { method: 'merge', admin: true });

  assert.equal(calls.filter((c) => c.type === 'runAgent').length, 0);
  assert.equal(calls.filter((c) => c.type === 'createIssue').length, 0);
});

test('CI failure triggers opencode hotfix PR to master, passes CI, and back-merges master -> dev', async () => {
  const { deps, calls } = createMockDeps({
    listWorkflowRunsForSha: async (sha) => {
      calls.push({ type: 'listWorkflowRunsForSha', sha });
      // First merge (dev -> master) fails CI
      if (sha.endsWith('0001')) {
        return [
          {
            id: 801,
            name: 'Build & Release PartyVibeIDE',
            path: '.github/workflows/release.yml',
            status: 'completed',
            conclusion: 'failure',
            html_url: 'https://github.com/fenazemax/partyVibeIDE/actions/runs/801',
          },
        ];
      }
      // Hotfix PR CI passes Quality gates
      if (sha.startsWith('hotfixsha')) {
        return [
          {
            id: 803,
            name: 'Quality gates',
            path: '.github/workflows/quality-gates.yml',
            status: 'completed',
            conclusion: 'success',
            html_url: 'https://github.com/fenazemax/partyVibeIDE/actions/runs/803',
          },
        ];
      }
      // Second merge (hotfix -> master) passes CI
      return [
        {
          id: 802,
          name: 'Build & Release PartyVibeIDE',
          path: '.github/workflows/release.yml',
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/fenazemax/partyVibeIDE/actions/runs/802',
        },
      ];
    },
  });

  const result = await runNightlyPromote({ dryRun: false }, deps);
  assert.equal(result.status, 'hotfixed');
  assert.equal(result.attempts.length, 1);
  assert.equal(result.attempts[0].branch, 'hotfix/nightly-2027-01-02');
  assert.equal(result.attempts[0].outcome, 'ci_passed');
  assert.equal(result.backMergePrNumber, 102);

  // Verify agent invocation used exact DeepSeek 4.1 flash model and received failed logs
  const agentCalls = calls.filter((c) => c.type === 'runAgent');
  assert.equal(agentCalls.length, 1);
  assert.equal(agentCalls[0].model, DEFAULT_AGENT_MODEL);
  assert.equal(agentCalls[0].model, 'opencode-go/deepseek-v4.1-flash');
  assert.match(agentCalls[0].prompt, /AssertionError: expected 1 to equal 2/);
  assert.match(agentCalls[0].prompt, /hotfix\/nightly-2027-01-02/);

  // Verify push went only to hotfix branch, never master
  const pushCalls = calls.filter((c) => c.type === 'commitAndPushHotfix');
  assert.equal(pushCalls.length, 1);
  assert.equal(pushCalls[0].branchName, 'hotfix/nightly-2027-01-02');

  // Verify 3 PRs in exact order: dev->master, hotfix->master, master->dev
  const createdPrs = calls.filter((c) => c.type === 'createPr');
  assert.equal(createdPrs.length, 3);
  assert.deepEqual(
    createdPrs.map((c) => `${c.head}->${c.base}`),
    ['dev->master', 'hotfix/nightly-2027-01-02->master', 'master->dev'],
  );

  // All merges use merge commit + admin bypass
  const merges = calls.filter((c) => c.type === 'mergePr');
  assert.equal(merges.length, 3);
  for (const m of merges) {
    assert.deepEqual(m.opts, { method: 'merge', admin: true });
  }

  assert.equal(calls.filter((c) => c.type === 'createIssue').length, 0);
});

test('exhausting 2 hotfix attempts stops, skips back-merge, and opens a bug issue with failed logs', async () => {
  const { deps, calls } = createMockDeps({
    listWorkflowRunsForSha: async (sha) => {
      calls.push({ type: 'listWorkflowRunsForSha', sha });
      return [
        {
          id: 901,
          name: 'Build & Release PartyVibeIDE',
          path: '.github/workflows/release.yml',
          status: 'completed',
          conclusion: 'failure',
          html_url: 'https://github.com/fenazemax/partyVibeIDE/actions/runs/901',
        },
      ];
    },
  });

  const result = await runNightlyPromote({ dryRun: false, maxHotfixAttempts: 2 }, deps);
  assert.equal(result.status, 'failed');
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].branch, 'hotfix/nightly-2027-01-02');
  assert.equal(result.attempts[1].branch, 'hotfix/nightly-2027-01-02-2');
  assert.equal(result.issueUrl, 'https://github.com/fenazemax/partyVibeIDE/issues/999');

  // Exactly 2 agent runs
  assert.equal(calls.filter((c) => c.type === 'runAgent').length, 2);

  // No back-merge PR (only dev->master + 2 hotfix PRs)
  const createdPrs = calls.filter((c) => c.type === 'createPr');
  assert.deepEqual(
    createdPrs.map((c) => `${c.head}->${c.base}`),
    ['dev->master', 'hotfix/nightly-2027-01-02->master', 'hotfix/nightly-2027-01-02-2->master'],
  );

  // Bug issue created with logs
  const issues = calls.filter((c) => c.type === 'createIssue');
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0].labels, ['bug']);
  assert.match(issues[0].body, /AssertionError: expected 1 to equal 2/);
  assert.match(issues[0].body, /hotfix\/nightly-2027-01-02-2/);
});

test('agent producing no changes on attempt 1 still retries attempt 2 and succeeds', async () => {
  let attemptIdx = 0;
  const { deps, calls } = createMockDeps({
    commitAndPushHotfix: async ({ branchName, baseSha, commitMessage }) => {
      attemptIdx += 1;
      calls.push({ type: 'commitAndPushHotfix', branchName, baseSha, commitMessage, attemptIdx });
      if (attemptIdx === 1) {
        return { pushed: false, commitCount: 0, headSha: baseSha };
      }
      return { pushed: true, commitCount: 1, headSha: 'hotfixsha0000000000000000000000000000002' };
    },
    listWorkflowRunsForSha: async (sha) => {
      calls.push({ type: 'listWorkflowRunsForSha', sha });
      if (sha.endsWith('0001')) {
        return [
          {
            id: 950,
            name: 'Build & Release PartyVibeIDE',
            path: '.github/workflows/release.yml',
            status: 'completed',
            conclusion: 'failure',
          },
        ];
      }
      if (sha.startsWith('hotfixsha')) {
        return [
          {
            id: 952,
            name: 'Quality gates',
            path: '.github/workflows/quality-gates.yml',
            status: 'completed',
            conclusion: 'success',
          },
        ];
      }
      return [
        {
          id: 951,
          name: 'Build & Release PartyVibeIDE',
          path: '.github/workflows/release.yml',
          status: 'completed',
          conclusion: 'success',
        },
      ];
    },
  });

  const result = await runNightlyPromote({ dryRun: false }, deps);
  assert.equal(result.status, 'hotfixed');
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].outcome, 'no_changes');
  assert.equal(result.attempts[1].outcome, 'ci_passed');
});

test('waitForCi times out cleanly when workflows stay in_progress past ciTimeoutMs', async () => {
  const { deps } = createMockDeps({
    listWorkflowRunsForSha: async () => [
      {
        id: 601,
        name: 'Build & Release PartyVibeIDE',
        path: '.github/workflows/release.yml',
        status: 'in_progress',
        conclusion: null,
      },
    ],
  });

  const ci = await waitForCi(
    { sha: 'abcdef1234567890', pollIntervalMs: 180_000, ciTimeoutMs: 540_000 },
    deps,
  );
  assert.equal(ci.ok, false);
  assert.equal(ci.reason, 'ci_timeout');
  assert.equal(ci.failedRuns.length, 1);
});

test('buildAgentEnv strips GitHub/promote tokens and git credential env vars while keeping OPENCODE_API_KEY', () => {
  const env = buildAgentEnv({
    PATH: '/usr/bin',
    HOME: '/home/runner',
    PROMOTE_TOKEN: 'ghp_secret_promote',
    GH_TOKEN: 'ghp_secret_gh',
    GITHUB_TOKEN: 'ghs_secret_actions',
    GIT_ASKPASS: '/tmp/askpass.sh',
    GIT_CONFIG_PARAMETERS: "'http.extraheader=secret'",
    GIT_CONFIG_KEY_0: 'http.extraheader',
    GIT_CONFIG_VALUE_0: 'secret',
    OPENCODE_API_KEY: 'oc_go_key_123',
  });

  assert.equal(env.PROMOTE_TOKEN, undefined);
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.GIT_ASKPASS, undefined);
  assert.equal(env.GIT_CONFIG_PARAMETERS, undefined);
  assert.equal(env.GIT_CONFIG_KEY_0, undefined);
  assert.equal(env.GIT_CONFIG_VALUE_0, undefined);
  assert.equal(env.OPENCODE_API_KEY, 'oc_go_key_123');
  assert.equal(env.CI, '1');
  assert.equal(env.PATH, '/usr/bin');
});

test('assertHotfixBranch forbids master, dev, and arbitrary non-hotfix branches', () => {
  assert.doesNotThrow(() => assertHotfixBranch(buildHotfixBranchName('2027-01-02', 1)));
  assert.doesNotThrow(() => assertHotfixBranch(buildHotfixBranchName('2027-01-02', 2)));
  assert.throws(() => assertHotfixBranch('master'), /Refusing non-hotfix branch/);
  assert.throws(() => assertHotfixBranch('dev'), /Refusing non-hotfix branch/);
  assert.throws(() => assertHotfixBranch('main'), /Refusing non-hotfix branch/);
  assert.throws(() => assertHotfixBranch('feature/something'), /Refusing non-hotfix branch/);
});

test('helpers: classifyWorkflowRuns, truncateLog, parseCliArgs, prompts and issue bodies', () => {
  assert.equal(classifyWorkflowRuns([]).status, 'none');
  assert.equal(
    classifyWorkflowRuns([
      { id: 1, path: '.github/workflows/nightly-promote.yml', status: 'in_progress' },
    ]).status,
    'none',
  );
  assert.equal(
    classifyWorkflowRuns([
      { id: 2, path: '.github/workflows/release.yml', status: 'completed', conclusion: 'skipped' },
    ]).status,
    'success',
  );

  const longText = 'A'.repeat(100) + 'TAIL';
  const truncated = truncateLog(longText, 10);
  assert.match(truncated, /truncated 94 leading characters/);
  assert.ok(truncated.endsWith('TAIL'));

  const parsed = parseCliArgs(['--dry-run', '--max-hotfix-attempts', '3'], {});
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.maxHotfixAttempts, 3);
  assert.equal(parsed.agentModel, 'opencode-go/deepseek-v4.1-flash');
  assert.deepEqual(parsed.requiredWorkflows, DEFAULT_REQUIRED_WORKFLOWS);
  assert.deepEqual(parsed.prRequiredWorkflows, DEFAULT_PR_REQUIRED_WORKFLOWS);

  const parsedCustomWorkflows = parseCliArgs(
    ['--required-workflows', '.github/workflows/release.yml, .github/workflows/quality-gates.yml'],
    {},
  );
  assert.deepEqual(parsedCustomWorkflows.requiredWorkflows, [
    '.github/workflows/release.yml',
    '.github/workflows/quality-gates.yml',
  ]);

  const prompt = buildHotfixPrompt({
    repo: 'fenazemax/partyVibeIDE',
    targetBranch: 'master',
    hotfixBranch: 'hotfix/nightly-2027-01-02',
    mergeSha: '1234567',
    attempt: 1,
    maxAttempts: 2,
    failedRuns: [{ id: 1, name: 'Release', conclusion: 'failure' }],
    failedLogs: 'boom',
  });
  assert.match(prompt, /Do NOT run `git push`/);

  const body = buildFailureIssueBody({
    repo: 'fenazemax/partyVibeIDE',
    sourceBranch: 'dev',
    targetBranch: 'master',
    initialMergeSha: '1234567',
    attempts: [{ attempt: 1, branch: 'hotfix/nightly-2027-01-02', outcome: 'ci_failed' }],
    lastFailedRuns: [{ id: 1, name: 'Release', conclusion: 'failure' }],
    lastFailedLogs: 'boom',
  });
  assert.match(body, /hotfix\/nightly-2027-01-02/);
  assert.match(body, /boom/);
});

test('no CI runs appearing after merge fails promote, opens issue, and never runs hotfix agent', async () => {
  const { deps, calls } = createMockDeps({
    listWorkflowRunsForSha: async (sha) => {
      calls.push({ type: 'listWorkflowRunsForSha', sha });
      return [];
    },
  });

  const result = await runNightlyPromote(
    { dryRun: false, pollIntervalMs: 15_000, ciAppearTimeoutMs: 60_000 },
    deps,
  );

  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'ci_no_runs');
  assert.equal(result.issueUrl, 'https://github.com/fenazemax/partyVibeIDE/issues/999');
  assert.equal(calls.filter((c) => c.type === 'runAgent').length, 0);
  assert.equal(calls.filter((c) => c.type === 'createIssue').length, 1);
});

test('missing required workflow (release.yml) fails promote, opens issue, and never runs hotfix agent', async () => {
  const { deps, calls } = createMockDeps({
    listWorkflowRunsForSha: async (sha) => {
      calls.push({ type: 'listWorkflowRunsForSha', sha });
      return [
        {
          id: 510,
          name: 'Some Other Check',
          path: '.github/workflows/other.yml',
          status: 'completed',
          conclusion: 'success',
        },
      ];
    },
  });

  const result = await runNightlyPromote(
    {
      dryRun: false,
      pollIntervalMs: 15_000,
      ciAppearTimeoutMs: 60_000,
      requiredWorkflows: ['.github/workflows/release.yml'],
    },
    deps,
  );

  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'ci_missing_required');
  assert.equal(result.issueUrl, 'https://github.com/fenazemax/partyVibeIDE/issues/999');
  assert.equal(calls.filter((c) => c.type === 'runAgent').length, 0);
  const issues = calls.filter((c) => c.type === 'createIssue');
  assert.equal(issues.length, 1);
  assert.match(issues[0].body, /release\.yml/);
});

test('non-zero hotfix agent exit code does not push or merge changes even if workspace changed', async () => {
  const { deps, calls } = createMockDeps({
    listWorkflowRunsForSha: async (sha) => {
      calls.push({ type: 'listWorkflowRunsForSha', sha });
      return [
        {
          id: 910,
          name: 'Build & Release PartyVibeIDE',
          path: '.github/workflows/release.yml',
          status: 'completed',
          conclusion: 'failure',
        },
      ];
    },
    runAgent: async ({ prompt, model, hotfixBranch }) => {
      calls.push({ type: 'runAgent', prompt, model, hotfixBranch });
      return { exitCode: 1 };
    },
  });

  const result = await runNightlyPromote({ dryRun: false, maxHotfixAttempts: 2 }, deps);

  assert.equal(result.status, 'failed');
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].outcome, 'agent_failed');
  assert.equal(result.attempts[1].outcome, 'agent_failed');
  // Never committed, pushed, created hotfix PR, or merged hotfix PR
  assert.equal(calls.filter((c) => c.type === 'commitAndPushHotfix').length, 0);
  assert.equal(calls.filter((c) => c.type === 'createPr').length, 1); // only initial dev -> master
  assert.equal(calls.filter((c) => c.type === 'mergePr').length, 1); // only initial dev -> master
  assert.equal(calls.filter((c) => c.type === 'createIssue').length, 1);
});

test('hotfix PR is not merged when hotfix PR CI fails, and merges only after hotfix PR CI is green', async () => {
  let pushAttempt = 0;
  const { deps, calls } = createMockDeps({
    commitAndPushHotfix: async ({ branchName, baseSha, commitMessage }) => {
      pushAttempt += 1;
      const headSha = `hotfixprhead000000000000000000000000000${pushAttempt}`;
      calls.push({ type: 'commitAndPushHotfix', branchName, baseSha, commitMessage, headSha });
      return { pushed: true, commitCount: 1, headSha };
    },
    listWorkflowRunsForSha: async (sha) => {
      calls.push({ type: 'listWorkflowRunsForSha', sha });
      // Initial dev -> master merge fails CI
      if (sha.endsWith('0001')) {
        return [
          {
            id: 920,
            name: 'Build & Release PartyVibeIDE',
            path: '.github/workflows/release.yml',
            status: 'completed',
            conclusion: 'failure',
          },
        ];
      }
      // Attempt 1 hotfix PR CI fails on headSha
      if (sha === 'hotfixprhead0000000000000000000000000001') {
        return [
          {
            id: 921,
            name: 'Quality gates',
            path: '.github/workflows/quality-gates.yml',
            status: 'completed',
            conclusion: 'failure',
          },
        ];
      }
      // Attempt 2 hotfix PR CI succeeds on headSha
      if (sha === 'hotfixprhead0000000000000000000000000002') {
        return [
          {
            id: 922,
            name: 'Quality gates',
            path: '.github/workflows/quality-gates.yml',
            status: 'completed',
            conclusion: 'success',
          },
        ];
      }
      // Post-merge CI on master succeeds
      return [
        {
          id: 923,
          name: 'Build & Release PartyVibeIDE',
          path: '.github/workflows/release.yml',
          status: 'completed',
          conclusion: 'success',
        },
      ];
    },
  });

  const result = await runNightlyPromote({ dryRun: false, maxHotfixAttempts: 2 }, deps);

  assert.equal(result.status, 'hotfixed');
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].outcome, 'pr_ci_failed');
  assert.equal(result.attempts[1].outcome, 'ci_passed');

  // PR #100 (dev->master) merged, PR #101 (attempt 1) NOT merged, PR #102 (attempt 2) merged, PR #103 (back-merge) merged
  const mergedPrNumbers = calls.filter((c) => c.type === 'mergePr').map((c) => c.prNumber);
  assert.deepEqual(mergedPrNumbers, [100, 102, 103]);

  // Verify attempt 2 PR CI was polled on headSha BEFORE PR #102 was merged
  const pr2PollIndex = calls.findIndex(
    (c) => c.type === 'listWorkflowRunsForSha' && c.sha === 'hotfixprhead0000000000000000000000000002',
  );
  const pr2MergeIndex = calls.findIndex((c) => c.type === 'mergePr' && c.prNumber === 102);
  assert.ok(pr2PollIndex !== -1, 'expected CI polling on hotfix PR #102 headSha');
  assert.ok(pr2MergeIndex !== -1, 'expected merge of hotfix PR #102');
  assert.ok(pr2PollIndex < pr2MergeIndex, 'hotfix PR CI must complete before merging hotfix PR');
});

test('CI timeout does not launch hotfix agent, fails promote, and opens timeout issue', async () => {
  const { deps, calls } = createMockDeps({
    listWorkflowRunsForSha: async (sha) => {
      calls.push({ type: 'listWorkflowRunsForSha', sha });
      return [
        {
          id: 930,
          name: 'Build & Release PartyVibeIDE',
          path: '.github/workflows/release.yml',
          status: 'in_progress',
          conclusion: null,
        },
      ];
    },
  });

  const result = await runNightlyPromote(
    { dryRun: false, pollIntervalMs: 180_000, ciTimeoutMs: 60 * 60 * 1000 },
    deps,
  );

  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'ci_timeout');
  assert.equal(result.issueUrl, 'https://github.com/fenazemax/partyVibeIDE/issues/999');
  assert.equal(calls.filter((c) => c.type === 'runAgent').length, 0);
  const issues = calls.filter((c) => c.type === 'createIssue');
  assert.equal(issues.length, 1);
  assert.match(issues[0].title, /60/);
  assert.match(issues[0].body, /60/);
});

test('non-failure CI conclusion (cancelled) does not launch hotfix agent and opens issue', async () => {
  const { deps, calls } = createMockDeps({
    listWorkflowRunsForSha: async (sha) => {
      calls.push({ type: 'listWorkflowRunsForSha', sha });
      return [
        {
          id: 940,
          name: 'Build & Release PartyVibeIDE',
          path: '.github/workflows/release.yml',
          status: 'completed',
          conclusion: 'cancelled',
        },
      ];
    },
  });

  const result = await runNightlyPromote({ dryRun: false }, deps);

  assert.equal(result.status, 'failed');
  assert.equal(calls.filter((c) => c.type === 'runAgent').length, 0);
  assert.equal(calls.filter((c) => c.type === 'createIssue').length, 1);
});

test('hotfix PR requires quality-gates.yml by default and refuses merge when only ui-guardrails succeeded', async () => {
  const { deps, calls } = createMockDeps({
    listWorkflowRunsForSha: async (sha) => {
      calls.push({ type: 'listWorkflowRunsForSha', sha });
      // Initial dev -> master merge fails release.yml
      if (sha.endsWith('0001')) {
        return [
          {
            id: 960,
            name: 'Build & Release PartyVibeIDE',
            path: '.github/workflows/release.yml',
            status: 'completed',
            conclusion: 'failure',
          },
        ];
      }
      // Hotfix PR only has ui-guardrails.yml green; quality-gates.yml never appeared
      return [
        {
          id: 961,
          name: 'UI guardrails',
          path: '.github/workflows/ui-guardrails.yml',
          status: 'completed',
          conclusion: 'success',
        },
      ];
    },
  });

  const result = await runNightlyPromote(
    { dryRun: false, pollIntervalMs: 15_000, ciAppearTimeoutMs: 60_000 },
    deps,
  );

  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'ci_missing_required');
  assert.equal(result.attempts.length, 1);
  assert.equal(result.attempts[0].outcome, 'pr_ci_missing_required');
  // Only the initial dev -> master PR was merged; hotfix PR was NOT merged
  assert.deepEqual(
    calls.filter((c) => c.type === 'mergePr').map((c) => c.prNumber),
    [100],
  );
  const issues = calls.filter((c) => c.type === 'createIssue');
  assert.equal(issues.length, 1);
  assert.match(issues[0].body, /quality-gates\.yml/);
});

test('prepareHotfixBranch cleans dirty tracked edits and untracked files between attempts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nightly-promote-clean-'));
  const remoteDir = join(root, 'remote.git');
  const workDir = join(root, 'work');

  const runGit = (cwd, args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  try {
    runGit(root, ['init', '--bare', remoteDir]);
    runGit(root, ['clone', remoteDir, workDir]);
    runGit(workDir, ['config', 'user.name', 'Test Bot']);
    runGit(workDir, ['config', 'user.email', 'test@partyvibe.local']);
    runGit(workDir, ['checkout', '-b', 'master']);

    writeFileSync(join(workDir, '.gitignore'), 'ignored.tmp\n', 'utf8');
    writeFileSync(join(workDir, 'tracked.txt'), 'clean-content\n', 'utf8');
    runGit(workDir, ['add', '.gitignore', 'tracked.txt']);
    runGit(workDir, ['commit', '-m', 'initial']);
    runGit(workDir, ['push', '-u', 'origin', 'master']);
    const baseSha = runGit(workDir, ['rev-parse', 'HEAD']);

    const deps = createDefaultDeps({
      repo: 'fenazemax/partyVibeIDE',
      token: '',
      opencodeApiKey: '',
      cwd: workDir,
      targetBranch: 'master',
    });

    await deps.prepareHotfixBranch('hotfix/nightly-2027-01-02', baseSha);

    // Simulate a failed attempt 1 that left modified tracked file, untracked file, and gitignored file
    writeFileSync(join(workDir, 'tracked.txt'), 'dirty-from-attempt-1\n', 'utf8');
    writeFileSync(join(workDir, 'leftover.txt'), 'untracked-from-attempt-1\n', 'utf8');
    writeFileSync(join(workDir, 'ignored.tmp'), 'keep-gitignored\n', 'utf8');

    // Attempt 2 starts on a fresh branch from baseSha
    await deps.prepareHotfixBranch('hotfix/nightly-2027-01-02-2', baseSha);

    assert.equal(readFileSync(join(workDir, 'tracked.txt'), 'utf8'), 'clean-content\n');
    assert.equal(existsSync(join(workDir, 'leftover.txt')), false);
    assert.equal(existsSync(join(workDir, 'ignored.tmp')), true);
    assert.equal(runGit(workDir, ['status', '--porcelain']), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
