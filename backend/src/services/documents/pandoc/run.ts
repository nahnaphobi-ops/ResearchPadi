import { spawn } from 'node:child_process';

/**
 * Runs Pandoc or Typst as a child process. Never through a shell, with only the
 * environment the tools need (no API keys or database settings), a time limit
 * and an output limit. What the tool writes to stderr is thrown away unread:
 * Pandoc's and Typst's warnings quote the paper, and paper text must not reach
 * the logs. A failure says why (the reason), never what the tool printed.
 */
export type RenderFailure = 'timeout' | 'output_too_large' | 'input_too_large' | 'exit' | 'spawn' | 'bad_output';

export class RenderError extends Error {
  readonly reason: RenderFailure;

  constructor(reason: RenderFailure) {
    super(`Document render failed: ${reason}`);
    this.name = 'RenderError';
    this.reason = reason;
  }
}

export interface RunOptions {
  input?: string | Buffer;
  cwd?: string;
  timeoutMs: number;
  maxOutputBytes: number;
}

export type RunTool = (command: string, args: string[], opts: RunOptions) => Promise<Buffer>;

/** The only variables a child process gets: where programs and temporary files are, and the locale. */
const PASSED_ENV = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'LC_CTYPE']);

export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && PASSED_ENV.has(name.toUpperCase())) out[name] = value;
  }
  return out;
}

export const runTool: RunTool = (command, args, opts) =>
  new Promise<Buffer>((resolve, reject) => {
    let settled = false;
    const chunks: Buffer[] = [];
    let size = 0;

    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: childEnv(),
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const fail = (reason: RenderFailure) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(new RenderError(reason));
    };
    const timer = setTimeout(() => fail('timeout'), opts.timeoutMs);

    child.on('error', () => fail('spawn'));
    child.stderr.resume();
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > opts.maxOutputBytes) fail('output_too_large');
      else chunks.push(chunk);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new RenderError('exit'));
    });

    // A tool that exits before reading all its input closes the pipe; the exit code says what happened.
    child.stdin.on('error', () => undefined);
    child.stdin.end(opts.input ?? '');
  });
