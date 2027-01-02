import type { AgentType } from '@partyvibe/shared';
import { cliAccountId, resolveCliModelName } from '../daemon/tui/cli-runner';
import { AgentError, type Effort } from '../daemon/tui/runtime';

export interface TuiSelectCommand {
  type: 'select';
  session: unknown;
  account: string;
  model: string;
  name: string;
  effort?: unknown;
  supportedEfforts?: unknown;
  defaultEffort?: unknown;
}

export interface CatalogModelEntry {
  slug: string;
  name: string;
  efforts?: string[];
  defaultEffort?: string;
}

export function buildTuiSelectCommand(
  input: Record<string, unknown>,
  resolveModelName: (account: string, model: string) => string,
): TuiSelectCommand {
  const { account, model, effort, supportedEfforts, defaultEffort } = input;
  if (typeof account !== 'string' || typeof model !== 'string') {
    throw new AgentError('Invalid model.');
  }
  const name = resolveModelName(account, model);
  return {
    type: 'select',
    session: input.session,
    account,
    model,
    name,
    ...(effort !== undefined ? { effort } : {}),
    ...(supportedEfforts !== undefined ? { supportedEfforts } : {}),
    ...(defaultEffort !== undefined ? { defaultEffort } : {}),
  };
}

export function splitOpenCodeModelVariant(model: string): {
  baseModel: string;
  variant?: string;
} {
  const trimmed = model.trim();
  const hashIdx = trimmed.indexOf('#');
  if (hashIdx > 0 && hashIdx < trimmed.length - 1) {
    return {
      baseModel: trimmed.slice(0, hashIdx),
      variant: trimmed.slice(hashIdx + 1),
    };
  }
  return { baseModel: trimmed };
}

export function prepareImportedTuiBinding(opts: {
  agentType: Exclude<AgentType, 'pty'>;
  model?: string;
  effort?: string;
}): {
  account: string;
  model: string;
  modelName: string;
  effort: Effort;
  supportedEfforts?: string[];
} {
  const account = cliAccountId(opts.agentType);
  const rawModel = opts.model?.trim() || '';
  if (!rawModel || rawModel === 'default') {
    return {
      account,
      model: 'default',
      modelName: resolveCliModelName(opts.agentType, 'default'),
      effort: '',
      supportedEfforts: [],
    };
  }
  const { baseModel, variant } =
    opts.agentType === 'opencode' ? splitOpenCodeModelVariant(rawModel) : { baseModel: rawModel };
  const effort = opts.effort?.trim() || variant || 'medium';
  return {
    account,
    model: baseModel,
    modelName: resolveCliModelName(opts.agentType, baseModel),
    effort,
  };
}

export function matchCatalogModelForLegacyBinding(
  models: CatalogModelEntry[],
  agentType: AgentType,
  savedModel: string,
): { model: CatalogModelEntry; extractedEffort?: string } | null {
  const direct = models.find((m) => m.slug === savedModel);
  if (direct) return { model: direct };
  if (agentType === 'opencode') {
    const { baseModel, variant } = splitOpenCodeModelVariant(savedModel);
    if (variant) {
      const matched = models.find((m) => m.slug === baseModel);
      if (matched) return { model: matched, extractedEffort: variant };
    }
  }
  return null;
}
