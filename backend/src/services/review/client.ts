import { childLogger } from '../../lib/logger.js';
import { anthropicCountTokens, anthropicStructured, logUsage, waitForModelSlot } from '../ai/gateway.service.js';
import type { ModelTier } from '../ai/models.js';
import type { Effort } from './config.js';
import { costOf, hasPricing, usageFromApi, type Cost, type TokenUsage } from './pricing.js';
import { withRetry } from './retry.js';

const log = childLogger('review-client');

// The calls go through the gateway (its client and system rules) with no SDK
// retries; withRetry here retries 429, overloaded and connection errors.

/** The model declined (stop_reason "refusal"). */
export class ReviewRefusalError extends Error {}

export interface StructuredCall {
  model: string;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  maxTokens: number;
  effort?: Effort;
  /** The paper's owner, named in the usage log's metadata. Prepaid work: not counted against their per-user rate limit. */
  userId?: string;
  /** reader, citation-judge and privacy-check are light (Haiku-class) work; supervisor is the review model; review-fix is the drafting model. */
  stage: 'reader' | 'supervisor' | 'citation-judge' | 'review-fix' | 'privacy-check';
  usdToGhs: number;
  retryAttempts: number;
  /** false for the dry run: no ai_usage_logs row. */
  logUsage?: boolean;
  meta?: Record<string, unknown>;
}

export interface StructuredResult {
  text: string;
  usage: TokenUsage;
  cost: Cost;
  stopReason: string | null;
  /** The model that served the request, as the API reported it. */
  model: string;
  latencyMs: number;
}

function tierFor(stage: StructuredCall['stage']): ModelTier {
  if (stage === 'supervisor') return 'supervision';
  return stage === 'review-fix' ? 'drafting' : 'light';
}

/** One structured-output call with retries, rate limiting and real usage. */
export async function callStructured(call: StructuredCall): Promise<StructuredResult> {
  const start = Date.now();
  const response = await withRetry(
    async () => {
      // Background work: waits for room under the model's global limit.
      // Not counted against the student's per-user cap (the paper is prepaid).
      await waitForModelSlot(call.model, 'anthropic', undefined, true);
      return anthropicStructured({
        model: call.model,
        systemPrompt: call.system,
        prompt: call.user,
        schema: call.schema,
        maxTokens: call.maxTokens,
        effort: call.effort,
      });
    },
    {
      attempts: call.retryAttempts,
      onRetry: ({ attempt, delayMs, status }) =>
        log.warn({ ...call.meta, stage: call.stage, model: call.model, attempt, delayMs, status }, 'Review call failed; retrying'),
    },
  );
  const latencyMs = Date.now() - start;

  const usage = usageFromApi(response.usage);
  const servedBy = response.model || call.model;
  const cost = costOf(hasPricing(servedBy) ? servedBy : call.model, usage, call.usdToGhs);

  if (call.logUsage !== false) {
    logUsage({
      // Logged like paper generation, with no user: a review is part of the paid
      // paper, so it must never count toward the student's daily AI allowance
      // (lib/ai-budget seeds that from this table). The owner is in the metadata.
      userId: undefined,
      provider: 'anthropic',
      model: servedBy,
      tier: tierFor(call.stage),
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsd: cost.usd,
      latencyMs,
      cached: usage.cacheReadTokens > 0,
      meta: {
        action: call.stage === 'citation-judge' ? 'citation-agent' : call.stage === 'privacy-check' ? 'privacy-check' : 'ai-review',
        paperUserId: call.userId ?? null,
        stage: call.stage,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        stopReason: response.stop_reason,
        ...call.meta,
      },
    }).catch((err) => log.debug({ err: err.message }, 'Usage log failed'));
  }

  if (response.stop_reason === 'refusal') {
    throw Object.assign(new ReviewRefusalError(`The ${call.stage} model declined the request`), { usage, cost });
  }

  const text = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  return { text, usage, cost, stopReason: response.stop_reason, model: servedBy, latencyMs };
}

/** Prompt size from the free token-count endpoint, for the reader's 100K guard. */
export async function countPromptTokens(args: {
  model: string;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  retryAttempts: number;
}): Promise<number> {
  return withRetry(
    () => anthropicCountTokens({ model: args.model, systemPrompt: args.system, prompt: args.user, schema: args.schema }),
    { attempts: args.retryAttempts },
  );
}
