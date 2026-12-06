import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pipelineConfig } from '../config.js';
import { STAGE_MODEL_DEFAULTS } from '../../ai/models.js';

test('v2 is off unless switched on, so today\'s pipeline runs unchanged', () => {
  const cfg = pipelineConfig({});
  assert.equal(cfg.v2, false);
  assert.equal(pipelineConfig({ PIPELINE_V2: 'true' }).v2, true);
});

test('the citation agent is on inside v2 unless switched off on its own', () => {
  assert.equal(pipelineConfig({ PIPELINE_V2: 'true' }).citationAgent, true);
  assert.equal(pipelineConfig({ PIPELINE_V2: 'true', CITATION_AGENT_ENABLED: 'false' }).citationAgent, false);
  assert.equal(pipelineConfig({ CITATION_AGENT_ENABLED: 'true' }).citationAgent, false, 'agent ran without v2');
});

test('stage models come from env, defaulting to the registry', () => {
  assert.deepEqual(pipelineConfig({}).models, STAGE_MODEL_DEFAULTS);
  const cfg = pipelineConfig({ REVIEW_MODEL: 'claude-fable-5-2', CITATION_CHECK_MODEL: ' claude-sonnet-5-5 ' });
  assert.equal(cfg.models.review, 'claude-fable-5-2');
  assert.equal(cfg.models.citationCheck, 'claude-sonnet-5-5');
  assert.equal(cfg.models.draft, STAGE_MODEL_DEFAULTS.draft);
});

test('citation caps default to the agreed limits and take env overrides', () => {
  const c = pipelineConfig({}).citations;
  assert.equal(c.maxRoundsPerClaim, 3);
  assert.ok(c.maxClaims > 0 && c.maxSearches > 0 && c.maxJudgeCalls > 0 && c.maxJudgeTokens > 0 && c.timeoutMs > 0);
  assert.equal(pipelineConfig({ CITATION_MAX_ROUNDS: '2' }).citations.maxRoundsPerClaim, 2);
});

test('a nonsense cap falls back to the default instead of removing the cap', () => {
  const d = pipelineConfig({}).citations;
  const c = pipelineConfig({ CITATION_MAX_ROUNDS: '0', CITATION_MAX_SEARCHES: 'lots', CITATION_TIMEOUT_MS: '-5' }).citations;
  assert.equal(c.maxRoundsPerClaim, d.maxRoundsPerClaim);
  assert.equal(c.maxSearches, d.maxSearches);
  assert.equal(c.timeoutMs, d.timeoutMs);
});

test('the scholarly APIs get a contact address', () => {
  assert.match(pipelineConfig({}).citations.contactEmail, /@/);
  assert.equal(pipelineConfig({ CROSSREF_MAILTO: 'team@example.org' }).citations.contactEmail, 'team@example.org');
});

test('Phase 2: keyed drafting and the review loop are on inside v2 with the agent, each switchable on its own', () => {
  const on = pipelineConfig({ PIPELINE_V2: 'true' });
  assert.equal(on.draftKeys, true);
  assert.equal(on.reviewLoop, true);
  assert.deepEqual(on.drafting, { keyRetries: 2 });
  assert.deepEqual(on.review, { maxRounds: 2, fixesBy: 'sonnet', fixMaxTokens: 8000, timeoutMs: 30 * 60 * 1000 });

  assert.equal(pipelineConfig({}).draftKeys, false);
  assert.equal(pipelineConfig({ PIPELINE_V2: 'true', CITATION_AGENT_ENABLED: 'false' }).draftKeys, false);
  const noLoop = pipelineConfig({ PIPELINE_V2: 'true', REVIEW_LOOP_ENABLED: 'false' });
  assert.equal(noLoop.draftKeys, true);
  assert.equal(noLoop.reviewLoop, false);
  assert.equal(pipelineConfig({ PIPELINE_V2: 'true', DRAFT_KEYS_ENABLED: 'false' }).reviewLoop, false);

  const custom = pipelineConfig({ PIPELINE_V2: 'true', REVIEW_FIXES_BY: 'supervisor', DRAFT_KEY_RETRIES: '0', REVIEW_LOOP_MAX_ROUNDS: '5' });
  assert.equal(custom.review.fixesBy, 'supervisor');
  assert.equal(custom.drafting.keyRetries, 0);
  // The brief caps the loop at 2 rounds.
  assert.equal(custom.review.maxRounds, 2);
});
