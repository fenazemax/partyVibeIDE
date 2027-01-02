import { Worker } from 'node:worker_threads';
import type { WorkflowContext, WorkflowJsonSchema, WorkflowMeta } from '@partyvibe/shared';

export interface SandboxHelperOptions {
  title?: string;
  provider?: string;
  model?: string;
  effort?: string;
  isolated?: boolean;
  schema?: WorkflowJsonSchema;
  timeoutMs?: number;
}

export interface SandboxReportOptions {
  wake?: boolean;
}

export interface SandboxHostHandlers {
  helper: (prompt: string, opts?: SandboxHelperOptions) => Promise<unknown>;
  phase: (name: string) => Promise<void>;
  log: (message: string, level?: 'info' | 'warn' | 'error') => Promise<void>;
  report: (result: unknown, opts?: SandboxReportOptions) => Promise<void>;
  partyAnnounce: (message: string) => Promise<{ sent: boolean; reason?: string }>;
}

export interface SandboxRunOptions {
  bodyCode: string;
  meta: WorkflowMeta;
  args: Record<string, unknown>;
  ctx: WorkflowContext;
  handlers: SandboxHostHandlers;
  syncTimeoutMs?: number;
  scriptSpinTimeoutMs?: number;
  runTimeoutMs?: number;
  maxOldGenerationSizeMb?: number;
  maxYoungGenerationSizeMb?: number;
}

export interface SandboxRunHandle {
  promise: Promise<unknown>;
  abort: (reason?: string) => void;
}

const DEFAULT_SYNC_TIMEOUT_MS = 5_000;
const DEFAULT_SCRIPT_SPIN_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_OLD_GEN_MB = 64;
const DEFAULT_MAX_YOUNG_GEN_MB = 16;

const WORKER_SCRIPT = `
'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');

if (!parentPort) {
  process.exit(1);
}

const GUEST_BOOTSTRAP = \`
(function(sendRpc, registerOnRpcRes, sendDone, argsJson, ctxJson, metaJson) {
  'use strict';
  const pending = new Map();
  let nextId = 1;

  function deepFreeze(obj) {
    if (obj && typeof obj === 'object') {
      Object.freeze(obj);
      for (const k of Object.keys(obj)) {
        deepFreeze(obj[k]);
      }
    }
    return obj;
  }

  registerOnRpcRes(function(msgJson) {
    const msg = JSON.parse(msgJson);
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) {
      entry.resolve(msg.resultJson === undefined ? undefined : JSON.parse(msg.resultJson));
    } else {
      entry.reject(new Error(String(msg.error || 'Workflow API error')));
    }
  });

  function callHost(method, payload) {
    return new Promise(function(resolve, reject) {
      const id = nextId++;
      pending.set(id, { resolve: resolve, reject: reject });
      let payloadJson;
      try {
        payloadJson = JSON.stringify(payload === undefined ? null : payload);
      } catch (err) {
        pending.delete(id);
        reject(new Error('Не удалось сериализовать аргументы ' + method + ': ' + (err && err.message ? err.message : String(err))));
        return;
      }
      sendRpc(JSON.stringify({ id: id, method: method, payloadJson: payloadJson }));
    });
  }

  async function helper(prompt, options) {
    if (typeof prompt !== 'string' || !prompt.trim()) {
      throw new Error('helper(prompt, options): prompt должен быть непустой строкой');
    }
    const opts = options && typeof options === 'object' ? options : {};
    return callHost('helper', { prompt: prompt, options: opts });
  }

  async function parallel(thunks) {
    if (!Array.isArray(thunks)) {
      throw new Error('parallel(thunks): ожидается массив функций или промисов');
    }
    return Promise.all(
      thunks.map(function(item) {
        return typeof item === 'function' ? Promise.resolve().then(function() { return item(); }) : Promise.resolve(item);
      })
    );
  }

  async function pipeline(items) {
    if (!Array.isArray(items)) {
      throw new Error('pipeline(items, ...stages): items должен быть массивом');
    }
    const rawStages = [];
    for (let i = 1; i < arguments.length; i++) {
      rawStages.push(arguments[i]);
    }
    const stages = rawStages.length === 1 && Array.isArray(rawStages[0]) ? rawStages[0] : rawStages;
    for (let s = 0; s < stages.length; s++) {
      if (typeof stages[s] !== 'function') {
        throw new Error('pipeline: каждая стадия должна быть функцией');
      }
    }
    return Promise.all(
      items.map(async function(originalItem, index) {
        let value = originalItem;
        for (let s = 0; s < stages.length; s++) {
          value = await stages[s](value, index, originalItem);
        }
        return value;
      })
    );
  }

  function phase(name) {
    return callHost('phase', { name: String(name == null ? '' : name) });
  }

  function log(message) {
    const text = typeof message === 'string' ? message : JSON.stringify(message);
    return callHost('log', { message: String(text == null ? '' : text), level: 'info' });
  }

  function report(result, options) {
    const opts = options && typeof options === 'object' ? options : {};
    return callHost('report', { result: result, options: { wake: Boolean(opts.wake) } });
  }

  const party = Object.freeze({
    announce: function(message) {
      return callHost('party.announce', { message: String(message == null ? '' : message) });
    },
  });

  function formatConsoleArgs(list) {
    return list.map(function(v) {
      if (typeof v === 'string') return v;
      try { return JSON.stringify(v); } catch (_) { return String(v); }
    }).join(' ');
  }

  const safeConsole = Object.freeze({
    log: function() { return callHost('log', { message: formatConsoleArgs(Array.prototype.slice.call(arguments)), level: 'info' }); },
    info: function() { return callHost('log', { message: formatConsoleArgs(Array.prototype.slice.call(arguments)), level: 'info' }); },
    warn: function() { return callHost('log', { message: formatConsoleArgs(Array.prototype.slice.call(arguments)), level: 'warn' }); },
    error: function() { return callHost('log', { message: formatConsoleArgs(Array.prototype.slice.call(arguments)), level: 'error' }); },
  });

  globalThis.helper = helper;
  globalThis.agent = helper;
  globalThis.parallel = parallel;
  globalThis.pipeline = pipeline;
  globalThis.phase = phase;
  globalThis.log = log;
  globalThis.report = report;
  globalThis.party = party;
  globalThis.console = safeConsole;
  globalThis.args = deepFreeze(JSON.parse(argsJson));
  globalThis.ctx = deepFreeze(JSON.parse(ctxJson));
  globalThis.meta = deepFreeze(JSON.parse(metaJson));

  return function runUserPromise(promise) {
    Promise.resolve(promise).then(
      function(val) {
        let valueJson;
        try {
          valueJson = val === undefined ? undefined : JSON.stringify(val);
        } catch (_) {
          valueJson = JSON.stringify(String(val));
        }
        sendDone(JSON.stringify({ ok: true, valueJson: valueJson }));
      },
      function(err) {
        const message = err && typeof err === 'object' && typeof err.message === 'string'
          ? err.message
          : String(err);
        sendDone(JSON.stringify({ ok: false, error: message }));
      }
    );
  };
})
\`;

let guestOnRpcRes = null;

parentPort.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'rpc_res' && guestOnRpcRes) {
    try {
      guestOnRpcRes(JSON.stringify(msg));
    } catch (err) {
      parentPort.postMessage({
        type: 'done',
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
});

try {
  const vmContext = vm.createContext(Object.create(null), {
    name: 'partyvibe-workflow-sandbox',
    codeGeneration: { strings: false, wasm: false },
  });

  const bootstrapScript = new vm.Script(GUEST_BOOTSTRAP, {
    filename: 'partyvibe-workflow-bootstrap.js',
    importModuleDynamically: () => {
      throw new Error('Импорт модулей запрещён в песочнице workflow');
    },
  });

  const initGuest = bootstrapScript.runInContext(vmContext, { timeout: 2000 });
  const runUserPromise = initGuest(
    (reqJson) => {
      parentPort.postMessage({ type: 'rpc', reqJson: String(reqJson) });
    },
    (fn) => {
      guestOnRpcRes = fn;
    },
    (doneJson) => {
      const parsed = JSON.parse(String(doneJson));
      parentPort.postMessage({ type: 'done', ...parsed });
    },
    workerData.argsJson,
    workerData.ctxJson,
    workerData.metaJson,
  );

  const wrappedSource = '(async () => {\\n"use strict";\\n' + workerData.bodyCode + '\\n})()';
  const userScript = new vm.Script(wrappedSource, {
    filename: workerData.filename || 'workflow.js',
    importModuleDynamically: () => {
      throw new Error('Импорт модулей запрещён в песочнице workflow');
    },
  });

  const resultPromise = userScript.runInContext(vmContext, {
    timeout: workerData.syncTimeoutMs,
    breakOnSigint: true,
  });

  runUserPromise(resultPromise);
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  parentPort.postMessage({
    type: 'done',
    ok: false,
    error: /timed out/i.test(msg)
      ? 'Выполнение скрипта прервано по таймауту (возможен бесконечный цикл)'
      : msg,
  });
}
`;

export function runWorkflowInSandbox(opts: SandboxRunOptions): SandboxRunHandle {
  const syncTimeoutMs = opts.syncTimeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
  const scriptSpinTimeoutMs = opts.scriptSpinTimeoutMs ?? DEFAULT_SCRIPT_SPIN_TIMEOUT_MS;
  const maxOldGenerationSizeMb = opts.maxOldGenerationSizeMb ?? DEFAULT_MAX_OLD_GEN_MB;
  const maxYoungGenerationSizeMb = opts.maxYoungGenerationSizeMb ?? DEFAULT_MAX_YOUNG_GEN_MB;

  let settled = false;
  let aborted = false;
  let abortReason = 'Остановлено пользователем';
  let pendingRpcCount = 0;
  let spinTimer: NodeJS.Timeout | null = null;
  let runTimer: NodeJS.Timeout | null = null;
  let worker: Worker | null = null;

  let resolvePromise!: (value: unknown) => void;
  let rejectPromise!: (err: Error) => void;

  const promise = new Promise<unknown>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });

  const clearTimers = () => {
    if (spinTimer) {
      clearTimeout(spinTimer);
      spinTimer = null;
    }
    if (runTimer) {
      clearTimeout(runTimer);
      runTimer = null;
    }
  };

  const finishOk = (value: unknown) => {
    if (settled) return;
    settled = true;
    clearTimers();
    const w = worker;
    worker = null;
    if (w) void w.terminate().catch(() => {});
    resolvePromise(value);
  };

  const finishErr = (err: Error) => {
    if (settled) return;
    settled = true;
    clearTimers();
    const w = worker;
    worker = null;
    if (w) void w.terminate().catch(() => {});
    rejectPromise(err);
  };

  const armSpinTimer = () => {
    if (spinTimer) {
      clearTimeout(spinTimer);
      spinTimer = null;
    }
    if (settled || pendingRpcCount > 0) return;
    spinTimer = setTimeout(() => {
      if (!settled && pendingRpcCount === 0) {
        finishErr(
          new Error(
            'Выполнение скрипта прервано: превышен лимит времени без вызовов API (возможен бесконечный цикл)',
          ),
        );
      }
    }, scriptSpinTimeoutMs);
  };

  if (opts.runTimeoutMs && opts.runTimeoutMs > 0) {
    runTimer = setTimeout(() => {
      finishErr(
        new Error(
          `Превышен общий таймаут выполнения workflow (${Math.round(opts.runTimeoutMs! / 60_000)} мин)`,
        ),
      );
    }, opts.runTimeoutMs);
  }

  try {
    worker = new Worker(WORKER_SCRIPT, {
      eval: true,
      env: {},
      workerData: {
        bodyCode: opts.bodyCode,
        filename: `${opts.meta.name}.js`,
        argsJson: JSON.stringify(opts.args ?? {}),
        ctxJson: JSON.stringify(opts.ctx),
        metaJson: JSON.stringify(opts.meta),
        syncTimeoutMs,
      },
      resourceLimits: {
        maxOldGenerationSizeMb,
        maxYoungGenerationSizeMb,
        stackSizeMb: 4,
      },
    });
  } catch (err) {
    finishErr(err instanceof Error ? err : new Error(String(err)));
    return {
      promise,
      abort: () => {},
    };
  }

  armSpinTimer();

  worker.on('message', (msg: unknown) => {
    if (settled || !msg || typeof msg !== 'object') return;
    const rec = msg as Record<string, unknown>;

    if (rec.type === 'done') {
      if (rec.ok) {
        const value =
          typeof rec.valueJson === 'string' ? (JSON.parse(rec.valueJson) as unknown) : undefined;
        finishOk(value);
      } else {
        finishErr(new Error(String(rec.error || 'Ошибка выполнения workflow')));
      }
      return;
    }

    if (rec.type === 'rpc' && typeof rec.reqJson === 'string') {
      let req: { id: number; method: string; payloadJson: string };
      try {
        req = JSON.parse(rec.reqJson) as { id: number; method: string; payloadJson: string };
      } catch {
        return;
      }

      pendingRpcCount++;
      if (spinTimer) {
        clearTimeout(spinTimer);
        spinTimer = null;
      }

      void (async () => {
        try {
          const payload = req.payloadJson
            ? (JSON.parse(req.payloadJson) as Record<string, unknown>)
            : {};
          let result: unknown;
          switch (req.method) {
            case 'helper':
              result = await opts.handlers.helper(
                String(payload.prompt ?? ''),
                (payload.options as SandboxHelperOptions | undefined) ?? {},
              );
              break;
            case 'phase':
              await opts.handlers.phase(String(payload.name ?? ''));
              break;
            case 'log':
              await opts.handlers.log(
                String(payload.message ?? ''),
                payload.level === 'warn' || payload.level === 'error' ? payload.level : 'info',
              );
              break;
            case 'report':
              await opts.handlers.report(
                payload.result,
                (payload.options as SandboxReportOptions | undefined) ?? {},
              );
              break;
            case 'party.announce':
              result = await opts.handlers.partyAnnounce(String(payload.message ?? ''));
              break;
            default:
              throw new Error(`Неизвестный метод API песочницы: ${req.method}`);
          }

          if (!settled && worker) {
            let resultJson: string | undefined;
            if (result !== undefined) {
              resultJson = JSON.stringify(result);
            }
            worker.postMessage({
              type: 'rpc_res',
              id: req.id,
              ok: true,
              ...(resultJson !== undefined ? { resultJson } : {}),
            });
          }
        } catch (err) {
          if (!settled && worker) {
            worker.postMessage({
              type: 'rpc_res',
              id: req.id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        } finally {
          pendingRpcCount = Math.max(0, pendingRpcCount - 1);
          if (!settled && pendingRpcCount === 0) {
            armSpinTimer();
          }
        }
      })();
    }
  });

  worker.on('error', (err) => {
    const code = (err as { code?: string }).code ?? '';
    const msg = err.message || String(err);
    if (
      code === 'ERR_WORKER_OUT_OF_MEMORY' ||
      /out of memory|heap limit/i.test(msg)
    ) {
      finishErr(new Error('Превышен лимит памяти песочницы workflow'));
      return;
    }
    finishErr(new Error(msg));
  });

  worker.on('exit', (code) => {
    if (settled) return;
    if (aborted) {
      finishErr(new Error(abortReason));
      return;
    }
    if (code !== 0) {
      finishErr(
        new Error(
          code === 134
            ? 'Превышен лимит памяти песочницы workflow'
            : `Песочница workflow завершилась неожиданно (код ${code})`,
        ),
      );
    } else {
      finishOk(undefined);
    }
  });

  return {
    promise,
    abort: (reason?: string) => {
      if (settled) return;
      aborted = true;
      if (reason) abortReason = reason;
      finishErr(new Error(abortReason));
    },
  };
}
