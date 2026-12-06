/**
 * The one place model IDs live. Every AI call goes through the gateway, which
 * picks a tier's failover chain from here (a test fails if a model ID appears
 * anywhere else in src/).
 *
 * Tiers are sized to the job, cheapest first:
 *   light       short edits of a selection, topic/question suggestions
 *   drafting    long-form writing (chapters, abstracts, references)
 *   supervision one review pass per paper, where quality matters most
 *   research    live web research with citations
 *
 * Prices are USD per 1M tokens (list price, Oct 2026) and only feed cost
 * estimates in usage logs. Re-check them when changing a model.
 */
export type Provider = 'anthropic' | 'perplexity';
export type ModelTier = 'light' | 'drafting' | 'supervision' | 'research';

export interface ModelConfig {
  provider: Provider;
  model: string;
  tier: ModelTier;
  maxTokens: number;
  inputPricePer1M: number;   // USD per 1M input tokens
  outputPricePer1M: number;  // USD per 1M output tokens
  supportsCaching: boolean;  // Anthropic prompt caching
  perRequestUsd?: number;    // flat fee per call (Perplexity search fee)
}

export const MODELS: Record<string, ModelConfig> = {
  // Anthropic (primary for every writing tier)
  'claude-haiku-5-5': {
    provider: 'anthropic',
    model: 'claude-haiku-5-5',
    tier: 'light',
    maxTokens: 4096,
    // Prompts over 100K tokens bill at $0.50 / $2.50; light-tier prompts stay far below.
    inputPricePer1M: 0.1,
    outputPricePer1M: 0.5,
    supportsCaching: true,
  },
  'claude-sonnet-5-5': {
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    tier: 'drafting',
    maxTokens: 8192,
    inputPricePer1M: 2.0,
    outputPricePer1M: 10.0,
    supportsCaching: true,
  },
  'claude-opus-5-5': {
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    tier: 'supervision',
    maxTokens: 8192,
    inputPricePer1M: 4.0,
    outputPricePer1M: 20.0,
    supportsCaching: true,
  },
  // Perplexity Agent API preset (`fast` replaced the retired `sonar` model).
  'fast': {
    provider: 'perplexity',
    model: 'fast',
    tier: 'research',
    maxTokens: 2048,
    inputPricePer1M: 1.0,
    outputPricePer1M: 1.0,
    supportsCaching: false,
    perRequestUsd: 0.005,
  },
};

// Model per tier. Student text goes to Anthropic only: there is no fallback to
// another provider, so on an outage or a full rate limit the gateway waits and
// retries instead (gateway.service.ts).
export const FAILOVER_CHAINS: Record<ModelTier, string[]> = {
  light: ['claude-haiku-5-5'],
  drafting: ['claude-sonnet-5-5'],
  supervision: ['claude-opus-5-5'],
  research: ['fast'],
};

/**
 * Default model per stage of the v2 paper pipeline (config/pipeline.ts reads
 * the env overrides: DRAFT_MODEL, NOTES_MODEL, REVIEW_MODEL,
 * CITATION_CHECK_MODEL, PRIVACY_MODEL). The review model can be switched to
 * Fable by env alone.
 */
export const STAGE_MODEL_DEFAULTS = {
  draft: 'claude-sonnet-5-5',
  notes: 'claude-haiku-5-5',
  review: 'claude-opus-5-5',
  citationCheck: 'claude-haiku-5-5',
  privacy: 'claude-haiku-5-5',
} as const;

/**
 * AI review stage (services/review): the reader takes notes, the supervisor
 * turns them into suggestions, and compare mode runs a second supervisor on the
 * same notes. Each is overridable by env (REVIEW_READER_MODEL,
 * REVIEW_SUPERVISOR_MODEL, REVIEW_COMPARE_MODEL). Their prices live in
 * services/review/pricing.json, which also prices Haiku's long-prompt tier.
 */
export const REVIEW_MODEL_DEFAULTS = {
  reader: 'claude-haiku-5-5',
  supervisor: 'claude-opus-5-5',
  compare: 'claude-fable-5-2',
} as const;

/** The model a tier uses when its primary provider is up (for callers outside the gateway). */
export function primaryModel(tier: ModelTier): ModelConfig {
  return MODELS[FAILOVER_CHAINS[tier][0]];
}

export function getModelConfig(modelName: string): ModelConfig | undefined {
  return MODELS[modelName];
}

export function getFailoverChain(tier: ModelTier): ModelConfig[] {
  return FAILOVER_CHAINS[tier]
    .map(name => MODELS[name])
    .filter(Boolean);
}

export function estimateCost(
  inputTokens: number,
  outputTokens: number,
  config: ModelConfig
): number {
  return (
    (inputTokens / 1_000_000) * config.inputPricePer1M +
    (outputTokens / 1_000_000) * config.outputPricePer1M +
    (config.perRequestUsd ?? 0)
  );
}
