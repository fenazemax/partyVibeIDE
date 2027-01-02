import type { AgentType, DiffFileStatus } from './index.js';

export type WorkflowCliAgent = Exclude<AgentType, 'pty'>;

export const WORKFLOW_VALID_AGENTS: readonly WorkflowCliAgent[] = [
  'claude',
  'codex',
  'agy',
  'opencode',
  'kimi',
  'grok',
] as const;

export type WorkflowScope = 'project' | 'global';
export type WorkflowTrigger = 'manual' | 'turn_finished';
export type WorkflowRunStatus =
  | 'queued'
  | 'running'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'interrupted';
export type WorkflowStepStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped';

export const WORKFLOW_VALID_TRIGGERS: readonly WorkflowTrigger[] = [
  'manual',
  'turn_finished',
] as const;

export type WorkflowJsonSchemaType =
  | 'object'
  | 'array'
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'null';

export interface WorkflowJsonSchema {
  type?: WorkflowJsonSchemaType | WorkflowJsonSchemaType[];
  title?: string;
  description?: string;
  default?: unknown;
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, WorkflowJsonSchema>;
  required?: string[];
  additionalProperties?: boolean | WorkflowJsonSchema;
  items?: WorkflowJsonSchema;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}

export interface WorkflowMeta {
  name: string;
  description: string;
  triggers: WorkflowTrigger[];
  inputs?: WorkflowJsonSchema;
}

export interface WorkflowDefinition {
  id: string;
  scope: WorkflowScope;
  projectId?: string;
  projectName?: string;
  filePath: string;
  fileName: string;
  name: string;
  description: string;
  triggers: WorkflowTrigger[];
  inputs?: WorkflowJsonSchema;
  enabled: boolean;
  valid: boolean;
  error?: string;
  shadowedByProject?: boolean;
  shadowsGlobal?: boolean;
  updatedAt: number;
}

export interface WorkflowSettings {
  enabledById: Record<string, boolean>;
  maxConcurrentRuns: number;
  maxParallelAgentsPerRun: number;
  maxAgentCallsPerRun: number;
  defaultStepTimeoutMinutes: number;
  maxRunTimeoutMinutes: number;
}

export interface WorkflowSettingsUpdate {
  enabledById?: Record<string, boolean>;
  maxConcurrentRuns?: number;
  maxParallelAgentsPerRun?: number;
  maxAgentCallsPerRun?: number;
  defaultStepTimeoutMinutes?: number;
  maxRunTimeoutMinutes?: number;
}

export const DEFAULT_WORKFLOW_SETTINGS: WorkflowSettings = {
  enabledById: {},
  maxConcurrentRuns: 4,
  maxParallelAgentsPerRun: 8,
  maxAgentCallsPerRun: 100,
  defaultStepTimeoutMinutes: 30,
  maxRunTimeoutMinutes: 120,
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function normalizeWorkflowSettings(
  raw?: Partial<WorkflowSettings> | null,
): WorkflowSettings {
  const src = raw ?? {};
  const enabledById: Record<string, boolean> = {};
  if (src.enabledById && typeof src.enabledById === 'object' && !Array.isArray(src.enabledById)) {
    for (const [key, val] of Object.entries(src.enabledById)) {
      if (typeof key === 'string' && key.trim() && typeof val === 'boolean') {
        enabledById[key] = val;
      }
    }
  }
  return {
    enabledById,
    maxConcurrentRuns: clampInt(
      src.maxConcurrentRuns,
      DEFAULT_WORKFLOW_SETTINGS.maxConcurrentRuns,
      1,
      16,
    ),
    maxParallelAgentsPerRun: clampInt(
      src.maxParallelAgentsPerRun,
      DEFAULT_WORKFLOW_SETTINGS.maxParallelAgentsPerRun,
      1,
      16,
    ),
    maxAgentCallsPerRun: clampInt(
      src.maxAgentCallsPerRun,
      DEFAULT_WORKFLOW_SETTINGS.maxAgentCallsPerRun,
      1,
      500,
    ),
    defaultStepTimeoutMinutes: clampInt(
      src.defaultStepTimeoutMinutes,
      DEFAULT_WORKFLOW_SETTINGS.defaultStepTimeoutMinutes,
      1,
      120,
    ),
    maxRunTimeoutMinutes: clampInt(
      src.maxRunTimeoutMinutes,
      DEFAULT_WORKFLOW_SETTINGS.maxRunTimeoutMinutes,
      5,
      480,
    ),
  };
}

export function makeWorkflowId(
  scope: WorkflowScope,
  name: string,
  projectId?: string,
): string {
  return scope === 'project'
    ? `project:${projectId ?? 'unknown'}:${name}`
    : `global:${name}`;
}

export interface WorkflowChangeFile {
  path: string;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
}

export interface WorkflowChangeSummary {
  files: WorkflowChangeFile[];
  diff: string;
  truncated: boolean;
  totalFiles: number;
}

export interface WorkflowContext {
  trigger: WorkflowTrigger;
  runId: string;
  workflow: {
    id: string;
    name: string;
    scope: WorkflowScope;
    description: string;
  };
  session: {
    id: string;
    title: string;
    provider: WorkflowCliAgent;
    model?: string;
    effort?: string;
    privateChat: boolean;
    lastAssistantText: string;
  } | null;
  worktree: {
    id: string;
    path: string;
    branch: string;
    projectId?: string;
    projectName?: string;
  };
  changes: WorkflowChangeSummary;
}

export interface WorkflowStepRecord {
  id: string;
  index: number;
  title: string;
  phase?: string;
  status: WorkflowStepStatus;
  provider: WorkflowCliAgent;
  model?: string;
  effort?: string;
  isolated?: boolean;
  helperSessionId?: string;
  worktreeId?: string;
  cached?: boolean;
  resultPreview?: string;
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

export interface WorkflowLogEntry {
  ts: number;
  level: 'info' | 'warn' | 'error' | 'phase';
  message: string;
}

export interface WorkflowRunRecord {
  id: string;
  workflowId: string;
  workflowName: string;
  workflowScope: WorkflowScope;
  filePath: string;
  trigger: WorkflowTrigger;
  status: WorkflowRunStatus;
  projectId?: string;
  worktreeId: string;
  worktreePath: string;
  branch: string;
  parentSessionId?: string;
  privateChat?: boolean;
  args: Record<string, unknown>;
  currentPhase?: string;
  steps: WorkflowStepRecord[];
  logs: WorkflowLogEntry[];
  result?: unknown;
  resultText?: string;
  error?: string;
  failedStepId?: string;
  totalAgentCalls: number;
  canResume?: boolean;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  updatedAt: number;
}

export interface WorkflowSnapshot {
  workflows: WorkflowDefinition[];
  runs: WorkflowRunRecord[];
  settings: WorkflowSettings;
}

export interface WorkflowRunRequest {
  workflowId?: string;
  name?: string;
  scope?: WorkflowScope;
  worktreeId: string;
  sessionId?: string;
  inputs?: Record<string, unknown>;
}

export interface WorkflowValidationResult {
  valid: boolean;
  meta?: WorkflowMeta;
  error?: string;
}

// ============================================================================
// JSON Schema Validation & Default Application (zero-dependency)
// ============================================================================

function getJsonValueType(value: unknown): WorkflowJsonSchemaType {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  switch (typeof value) {
    case 'string':
      return 'string';
    case 'boolean':
      return 'boolean';
    case 'number':
      return Number.isInteger(value) ? 'integer' : 'number';
    case 'object':
      return 'object';
    default:
      return 'null';
  }
}

function matchesSchemaType(value: unknown, expected: WorkflowJsonSchemaType): boolean {
  const actual = getJsonValueType(value);
  if (expected === 'number') return actual === 'number' || actual === 'integer';
  return actual === expected;
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqualJson(item, b[i]));
  }
  if (typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a as Record<string, unknown>);
    const kb = Object.keys(b as Record<string, unknown>);
    if (ka.length !== kb.length) return false;
    return ka.every(
      (k) =>
        Object.hasOwn(b as Record<string, unknown>, k) &&
        deepEqualJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    );
  }
  return false;
}

function cloneJsonValue<T>(value: T): T {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

export function applyJsonSchemaDefaults(
  input: unknown,
  schema?: WorkflowJsonSchema,
): Record<string, unknown> {
  const base: Record<string, unknown> =
    input && typeof input === 'object' && !Array.isArray(input)
      ? cloneJsonValue(input as Record<string, unknown>)
      : {};
  if (!schema || !schema.properties) return base;
  for (const [key, propSchema] of Object.entries(schema.properties)) {
    if (base[key] === undefined && propSchema.default !== undefined) {
      base[key] = cloneJsonValue(propSchema.default);
    }
  }
  return base;
}

function validateNode(
  value: unknown,
  schema: WorkflowJsonSchema,
  path: string,
  errors: string[],
): void {
  if (schema.const !== undefined && !deepEqualJson(value, schema.const)) {
    errors.push(`${path}: должно равняться ${JSON.stringify(schema.const)}`);
    return;
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    if (!schema.enum.some((opt) => deepEqualJson(value, opt))) {
      errors.push(`${path}: допустимые значения: ${schema.enum.map((v) => JSON.stringify(v)).join(', ')}`);
      return;
    }
  }

  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!allowed.some((t) => matchesSchemaType(value, t))) {
      errors.push(`${path}: ожидается тип ${allowed.join(' | ')}, получено ${getJsonValueType(value)}`);
      return;
    }
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${path}: минимальная длина ${schema.minLength}`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push(`${path}: максимальная длина ${schema.maxLength}`);
    }
    if (schema.pattern !== undefined) {
      try {
        const re = new RegExp(schema.pattern);
        if (!re.test(value)) {
          errors.push(`${path}: не соответствует шаблону ${schema.pattern}`);
        }
      } catch {
        errors.push(`${path}: некорректный RegExp pattern в схеме`);
      }
    }
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      errors.push(`${path}: число должно быть конечным`);
    }
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${path}: значение должно быть >= ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push(`${path}: значение должно быть <= ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${path}: минимум элементов ${schema.minItems}`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      errors.push(`${path}: максимум элементов ${schema.maxItems}`);
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        validateNode(value[i], schema.items, `${path}[${i}]`, errors);
      }
    }
  }

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.hasOwn(obj, reqKey) || obj[reqKey] === undefined) {
          errors.push(`${path}.${reqKey}: обязательное поле`);
        }
      }
    }
    const props = schema.properties ?? {};
    for (const [key, propVal] of Object.entries(obj)) {
      if (propVal === undefined) continue;
      if (Object.hasOwn(props, key)) {
        validateNode(propVal, props[key]!, `${path}.${key}`, errors);
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}.${key}: лишнее поле запрещено схемой`);
      } else if (
        schema.additionalProperties &&
        typeof schema.additionalProperties === 'object'
      ) {
        validateNode(propVal, schema.additionalProperties, `${path}.${key}`, errors);
      }
    }
  }
}

export function validateJsonSchemaValue(
  value: unknown,
  schema: WorkflowJsonSchema,
): { ok: true; value: unknown } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  validateNode(value, schema, '$', errors);
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value };
}

/**
 * Extracts a JSON value from an agent's text response (raw JSON, fenced ```json block,
 * or balanced JSON object/array substring).
 */
export function extractJsonFromText(rawText: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: 'Пустой ответ агента (ожидался JSON)' };
  }

  // 1. Direct parse
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    // continue
  }

  // 2. Last fenced ```json ... ``` or ``` ... ``` block
  const fenceMatches = [...trimmed.matchAll(/```(?:json)?\s*\r?\n([\s\S]*?)```/gi)];
  for (let i = fenceMatches.length - 1; i >= 0; i--) {
    const candidate = fenceMatches[i]?.[1]?.trim();
    if (!candidate) continue;
    try {
      return { ok: true, value: JSON.parse(candidate) };
    } catch {
      // try earlier block
    }
  }

  // 3. Scan for balanced top-level object/array from the end (most likely final JSON answer)
  const starts: number[] = [];
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '{' || ch === '[') starts.push(i);
  }
  for (let s = starts.length - 1; s >= 0; s--) {
    const startIdx = starts[s]!;
    const open = trimmed[startIdx]!;
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = startIdx; i < trimmed.length; i++) {
      const ch = trimmed[i]!;
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === open) {
        depth++;
      } else if (ch === close) {
        depth--;
        if (depth === 0) {
          const slice = trimmed.slice(startIdx, i + 1);
          try {
            return { ok: true, value: JSON.parse(slice) };
          } catch {
            break;
          }
        }
      }
    }
  }

  return { ok: false, error: 'Не удалось извлечь валидный JSON из ответа агента' };
}
