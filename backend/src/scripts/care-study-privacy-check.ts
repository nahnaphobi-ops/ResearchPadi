/**
 * Live check of care study privacy (decision D5) against the real model.
 *
 *   npm run care-study:privacy-check
 *   npm run care-study:privacy-check -- --privacy-agent     (also runs the privacy agent on the result)
 *
 * Writes one care study from an invented order (an invented clinic, a date and a
 * ward and bed in the case description) and records every model call. It checks:
 * - LEAKS: a date, the clinic or a ward/bed number in any prompt the model received.
 *   Any leak makes the script exit with code 1.
 * - LABELS: each label sent ([LMP], [Day 3], [Facility]…) and whether the reply copied
 *   it with its brackets, or wrote its words without them (then it is never swapped back).
 * - The delivered text: "[Student to supply: …]" placeholders and labels left unswapped.
 * - With --privacy-agent, the agent's flags on the delivered text.
 *
 * Makes real Anthropic API calls and costs real money (about one care study).
 * Writes nothing to the papers table. Prints counts, labels and short excerpts of
 * invented text; the full report and the care study go to a temp folder.
 */
import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { supabase } from '../db/supabase.js';
import { routeDrafting, routeSupervision } from '../services/ai/router.service.js';
import { checkCareStudyPrivacy } from '../services/care-study/privacy-agent.js';
import { finalTextCheck, labelUse, promptLeaks, type ModelCall } from '../services/care-study/privacy-live-check.js';
import { redactionEnabled } from '../services/care-study/redaction.js';
import { recordRedactor, writeCareStudy } from '../services/pipeline/care-study-writer.service.js';
import type { CareStudyBrief } from '../services/pipeline/care-study.service.js';

// Exit after a short pause: on Windows, process.exit while the logger's worker
// thread is still starting aborts Node with a libuv assertion.
const finish = (code: number) => new Promise<never>(() => setTimeout(() => process.exit(code), 300));
const say = (...parts: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const withAgent = process.argv.includes('--privacy-agent');

// Invented: no such clinic, ward or patient.
const FACILITY = 'Nkwanta Hill Test Clinic';
const BRIEF: CareStudyBrief = {
  caseFocus: `Primigravida with anaemia in pregnancy, first seen at ${FACILITY} on 3 March 2026, admitted to Ward B bed 4`,
  parity: 'primigravida',
  gestationAtFirstContact: 16,
  deliveryMode: 'spontaneous vaginal delivery',
  region: 'Ashanti',
  facility: FACILITY,
};

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('ANTHROPIC_API_KEY is not set. This check makes real model calls.');
  await finish(2);
}
if (!redactionEnabled()) {
  console.error('CARE_STUDY_REDACTION=false: redaction is off, so there is nothing to check. Remove it and run again.');
  await finish(2);
}

async function spendSince(since: string): Promise<number | null> {
  const { data, error } = await supabase.from('ai_usage_logs').select('cost_usd').gte('created_at', since).limit(1000);
  if (error) return null;
  return (data ?? []).reduce((sum, r) => sum + (Number(r.cost_usd) || 0), 0);
}

const calls: ModelCall[] = [];
const started = new Date().toISOString();
say('Writing one invented care study with the live model...');

const result = await writeCareStudy(BRIEF, {
  onProgress: async (step) => say(step),
  deps: {
    // The writer wraps these with redaction, so they see exactly what the model sees.
    // System prompts are not redacted, so they are scanned for leaks too.
    draft: async (prompt, opts) => {
      const reply = await routeDrafting(prompt, { action: opts.action }, { systemPrompt: opts.systemPrompt, maxTokens: opts.maxTokens });
      calls.push({ kind: 'draft', prompt: `${opts.systemPrompt ?? ''}\n\n${prompt}`, reply });
      return reply;
    },
    supervise: async (prompt, opts) => {
      const reply = await routeSupervision(prompt, opts);
      calls.push({ kind: 'supervise', prompt: `${opts.systemPrompt}\n\n${prompt}`, reply: reply.text });
      return reply;
    },
  },
}).catch(async (err: Error) => {
  console.error(`The care study failed: ${err.name}: ${String(err.message).slice(0, 200)}`);
  return finish(1);
});

// A label is any bracketed text the record's redactor would swap back, or a generic one.
const redactor = recordRedactor(result.record);
const isLabel = (inner: string) => redactor.restore(`[${inner}]`) !== `[${inner}]`;

const leaks = promptLeaks(calls, [FACILITY]);
const uses = calls.flatMap((c, i) => labelUse(c, isLabel).map((u) => ({ call: i, ...u })));
const sentLabels = new Set(uses.map((u) => u.label));
const rewritten = uses.filter((u) => u.unbracketed > 0);
const final = finalTextCheck(result.content);

let agentFlags: Awaited<ReturnType<typeof checkCareStudyPrivacy>> | null = null;
if (withAgent) {
  say('Running the privacy agent on the delivered text...');
  agentFlags = await checkCareStudyPrivacy({ content: result.content, record: result.record, meta: { script: 'care-study-privacy-check' } });
}

const spent = await spendSince(started);
const dir = join(tmpdir(), `care-study-privacy-check-${Date.now()}`);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'care-study.md'), result.content);
writeFileSync(join(dir, 'report.json'), JSON.stringify({ brief: BRIEF, calls: calls.length, leaks, uses, final, agentFlags, spentUsd: spent }, null, 2));
writeFileSync(join(dir, 'calls.json'), JSON.stringify(calls, null, 2));

console.log('');
console.log(`Model calls: ${calls.length} (${calls.filter((c) => c.kind === 'draft').length} drafting, ${calls.filter((c) => c.kind === 'supervise').length} supervision)`);
console.log(`LEAKS in prompts: ${leaks.length}`);
for (const l of leaks.slice(0, 10)) console.log(`  call ${l.call + 1}: ${l.kind} "${l.text}"`);
console.log(`Labels sent: ${sentLabels.size} (${[...sentLabels].slice(0, 12).join(', ')}${sentLabels.size > 12 ? ', …' : ''})`);
console.log(`Labels kept with brackets: ${uses.reduce((n, u) => n + u.kept, 0)} uses`);
console.log(`Labels possibly rewritten without brackets: ${rewritten.length} label/call pairs (read these; some are ordinary words such as "Day 3")`);
for (const u of rewritten.slice(0, 8)) console.log(`  call ${u.call + 1}: [${u.label}] ×${u.unbracketed}: …${u.examples[0]}…`);
console.log(`Delivered text: ${final.studentToSupply} "[Student to supply]" placeholders, ${final.leftoverLabels.length} labels never swapped back${final.leftoverLabels.length ? ` (${final.leftoverLabels.join(', ')})` : ''}`);
if (agentFlags) console.log(`Privacy agent: ${agentFlags.length} flags${agentFlags.length ? ` (${agentFlags.map((f) => `${f.category}/${f.source}`).join(', ')})` : ''}`);
console.log(`Spend: ${spent === null ? 'unknown (could not read ai_usage_logs)' : `USD ${spent.toFixed(4)}`}`);
console.log(`Full report and the care study: ${dir}`);
console.log('');
console.log(leaks.length ? 'FAIL: something identifying reached the model. Do not turn on care study sales until this is fixed.' : 'PASS: no date, clinic or ward/bed number reached the model.');

await finish(leaks.length ? 1 : 0);
