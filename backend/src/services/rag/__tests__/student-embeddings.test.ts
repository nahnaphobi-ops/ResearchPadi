import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import axios, { type AxiosAdapter } from 'axios';

// Anthropic only for now: student text (sentences, uploads, questions, topics)
// goes to no embedding provider unless STUDENT_TEXT_EMBEDDINGS_ENABLED=true.
// A key is set on purpose, so only the switch keeps the text at home.
Object.assign(process.env, {
  AI_OFFLINE: 'false',
  OPENAI_API_KEY: 'sk-test',
  STUDENT_TEXT_EMBEDDINGS_ENABLED: '',
  REDIS_URL: '',
  SUPABASE_URL: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
});

let hosts: string[] = [];
const adapter: AxiosAdapter = async (config) => {
  hosts.push(new URL(config.url ?? '', config.baseURL).host);
  const count = Array.isArray(config.data ? JSON.parse(config.data).input : null) ? JSON.parse(config.data).input.length : 1;
  const data = { data: Array.from({ length: count }, (_, index) => ({ index, embedding: [0.1, 0.2, 0.3] })) };
  return { data, status: 200, statusText: 'OK', headers: {}, config };
};
axios.defaults.adapter = adapter;

beforeEach(() => { hosts = []; process.env.STUDENT_TEXT_EMBEDDINGS_ENABLED = ''; });

const embedder = await import('../embedder.service.js');
const pdfChat = await import('../../ai/pdf-chat.service.js');

const NOTE = 'Ward notes: oxytocin given after delivery to manage postpartum haemorrhage at the district hospital.';

test('student text is not embedded while the switch is off', async () => {
  assert.equal(await embedder.embedStudentText(NOTE), null);
  assert.deepEqual(await embedder.embedStudentTexts([NOTE, NOTE]), [null, null]);
  assert.deepEqual(hosts, []);
});

test('switching it on embeds student text again (so the check above can fail)', async () => {
  process.env.STUDENT_TEXT_EMBEDDINGS_ENABLED = 'true';
  assert.ok(Array.isArray(await embedder.embedStudentText(NOTE)));
  assert.ok(hosts.includes('api.openai.com'));
});

test('public library text is still embedded with the switch off', async () => {
  assert.ok(Array.isArray(await embedder.generateEmbedding('A published abstract on mobile money in Ghana.')));
  assert.ok(hosts.includes('api.openai.com'));
});

test('PDF chat finds passages by keyword and sends the student PDF nowhere', async () => {
  await pdfChat.processPDF('pdf-test', 'notes.pdf', `${NOTE}\n\nThe midwife checked the fundus every fifteen minutes.`);
  const found = await pdfChat.findRelevantChunks('postpartum haemorrhage oxytocin', ['pdf-test']);
  assert.ok(found.length > 0, 'expected a keyword match');
  assert.deepEqual(hosts, []);
  pdfChat.removePdf('pdf-test');
});

test('only library code calls the raw embedder: student text goes through embedStudentText', () => {
  const src = fileURLToPath(new URL('../../../', import.meta.url));
  const allowed = new Set([
    'scripts/embed-knowledge.ts',
    'scripts/harvest-repositories.ts',
    'scripts/verify-sources.ts',
    'services/citations/sources.service.ts',
    'services/rag/document-ingester.service.ts',
    'services/rag/harvester.service.ts',
    'services/rag/embedder.service.ts',
  ]);
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(path); continue; }
      if (!entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts')) continue;
      const file = relative(src, path).split('\\').join('/');
      if (!allowed.has(file) && /\bgenerateEmbeddings?\s*\(/.test(readFileSync(path, 'utf8'))) offenders.push(file);
    }
  };
  walk(src);
  assert.deepEqual(offenders, [], `use embedStudentText(s) for student text in: ${offenders.join(', ')}`);
});
