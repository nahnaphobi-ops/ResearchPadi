import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTool, RenderError } from '../pandoc/run.js';

// Real child processes (Node itself), so these run without Pandoc installed.
const node = process.execPath;
const limits = { timeoutMs: 10_000, maxOutputBytes: 1_000_000 };

const failure = async (p: Promise<unknown>): Promise<RenderError> => {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof RenderError, `expected a RenderError, got ${String(err)}`);
    return err;
  }
  assert.fail('expected the run to fail');
};

test('returns what the program writes, with the input on stdin', async () => {
  const out = await runTool(node, ['-e', 'process.stdin.pipe(process.stdout)'], { ...limits, input: 'invented text ɛ ɔ' });
  assert.equal(out.toString('utf8'), 'invented text ɛ ɔ');
});

test('a failing program is an error that carries no output', async () => {
  const err = await failure(runTool(node, ['-e', 'process.stderr.write("INVENTED PAPER TEXT"); process.exit(3)'], limits));
  assert.equal(err.reason, 'exit');
  assert.doesNotMatch(`${err.message} ${err.stack}`, /INVENTED PAPER TEXT/);
});

test('a program that runs too long is stopped', async () => {
  const started = Date.now();
  const err = await failure(runTool(node, ['-e', 'setTimeout(() => {}, 20000)'], { ...limits, timeoutMs: 300 }));
  assert.equal(err.reason, 'timeout');
  assert.ok(Date.now() - started < 5000);
});

test('output over the limit is refused', async () => {
  const err = await failure(runTool(node, ['-e', 'process.stdout.write("x".repeat(200000))'], { ...limits, maxOutputBytes: 1000 }));
  assert.equal(err.reason, 'output_too_large');
});

test('arguments are passed as they are, never through a shell', async () => {
  const out = await runTool(node, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', 'a && echo pwned', '$(whoami)'], limits);
  assert.deepEqual(JSON.parse(out.toString('utf8')), ['a && echo pwned', '$(whoami)']);
});

test('the program does not see the server secrets', async () => {
  process.env.ANTHROPIC_API_KEY_TEST_ONLY = 'not-a-real-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY_TEST_ONLY = 'not-a-real-key';
  try {
    const out = await runTool(node, ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env)))'], limits);
    const keys = JSON.parse(out.toString('utf8')) as string[];
    assert.ok(!keys.some((k) => /KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL|SUPABASE/i.test(k)), keys.join(','));
  } finally {
    delete process.env.ANTHROPIC_API_KEY_TEST_ONLY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY_TEST_ONLY;
  }
});

test('a program that cannot start is an error', async () => {
  const err = await failure(runTool('researchpadi-no-such-program', [], limits));
  assert.equal(err.reason, 'spawn');
});
