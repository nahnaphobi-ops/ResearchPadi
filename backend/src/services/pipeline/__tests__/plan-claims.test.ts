import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPaperPlanPrompt, parsePaperPlan, planMaxTokens } from '../plan.service.js';

const input = { topic: 'Mobile money and saving among market women in Kumasi', course: 'Banking and Finance', sources: [] };

const good = {
  problem: 'p', aim: 'a',
  objectives: ['To examine use', 'To assess barriers'],
  researchQuestions: ['How is it used?', 'What barriers exist?'],
  literatureThemes: ['T1', 'T2', 'T3', 'T4'],
  framework: { name: 'Technology Acceptance Model', rationale: 'r' },
  design: { approach: 'quantitative', sampleSize: 200 },
  findingThemes: ['F1', 'F2', 'F3'],
  ghanaContext: [],
  argument: 'arg',
};

test('the v1 plan prompt is unchanged: it asks for no claims', () => {
  assert.doesNotMatch(buildPaperPlanPrompt(input), /"claims"/);
});

test('the v2 plan prompt asks for the claims that need sources, each with a search', () => {
  const prompt = buildPaperPlanPrompt({ ...input, withClaims: true });
  assert.match(prompt, /"claims"/);
  assert.match(prompt, /"query"/);
  assert.match(prompt, /not the study's own findings/i);
});

test('a v2 plan gets room for its claims; the v1 plan keeps its budget', () => {
  // A live v2 run cut every plan off at 3000 output tokens: the plan plus 12 to 24 claims needs more.
  assert.equal(planMaxTokens({ withClaims: false }), 3000);
  assert.ok(planMaxTokens({ withClaims: true }) >= 8000);
});

test('claims are parsed with ids in order, a section, the text and a search', () => {
  const plan = parsePaperPlan(JSON.stringify({
    ...good,
    claims: [
      { section: 'Chapter 1', text: 'Mobile money accounts outnumber bank accounts in Ghana.', query: 'mobile money accounts Ghana financial inclusion' },
      { section: 'Chapter 2', text: '  Market women save mostly through susu collectors. ', query: '' },
      { section: 'Chapter 2', text: '' },
      'not a claim',
    ],
  }));
  assert.ok(plan);
  assert.deepEqual(plan.claims, [
    { id: 'c1', section: 'Chapter 1', text: 'Mobile money accounts outnumber bank accounts in Ghana.', query: 'mobile money accounts Ghana financial inclusion' },
    { id: 'c2', section: 'Chapter 2', text: 'Market women save mostly through susu collectors.', query: 'Market women save mostly through susu collectors.' },
  ]);
});

test('a plan without claims has none, and the list is capped', () => {
  assert.deepEqual(parsePaperPlan(JSON.stringify(good))?.claims, []);
  const many = Array.from({ length: 60 }, (_, i) => ({ section: 'Chapter 2', text: `Claim number ${i}.`, query: `q ${i}` }));
  assert.equal(parsePaperPlan(JSON.stringify({ ...good, claims: many }))?.claims.length, 40);
});
