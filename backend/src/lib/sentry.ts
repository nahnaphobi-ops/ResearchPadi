import * as Sentry from '@sentry/node';
import type { ErrorEvent } from '@sentry/node';

/**
 * Error tracking with Sentry. Off unless SENTRY_DSN is set.
 *
 * Student text stays with Anthropic: an event carries the error's type, a
 * shortened message and the stack trace (file, line, function), plus runtime
 * details. It never carries request bodies, headers, cookies, query strings,
 * local variables, breadcrumbs, users or log lines. No tracing and no profiling.
 *
 * Imported before the app (see index.ts) so it is ready before the first request.
 */

const MAX_TEXT = 300;

const PHONE = /\+?\b233\d{9}\b|\b0[25]\d{8}\b/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

/** Shortens a message and hides phone numbers and email addresses (database errors can quote them). */
const cut = (s: string | undefined) => {
  if (!s) return s;
  const safe = s.replace(PHONE, '[phone]').replace(EMAIL, '[email]');
  return safe.length > MAX_TEXT ? `${safe.slice(0, MAX_TEXT)}…` : safe;
};

/** Removes everything from an event except what is needed to find the bug. */
export function scrubEvent<T extends ErrorEvent>(event: T): T {
  if (event.request) {
    // No query, and long path parts (ids, share-link tokens) hidden.
    const url = event.request.url?.split(/[?#]/)[0].replace(/\/[\w-]{16,}(?=\/|$)/g, '/:id');
    event.request = { method: event.request.method, url };
  }
  delete event.user;
  delete event.extra;
  delete event.breadcrumbs;
  if (event.message) event.message = cut(event.message);
  if (event.logentry?.message) event.logentry = { message: cut(event.logentry.message) };
  for (const ex of event.exception?.values ?? []) {
    ex.value = cut(ex.value);
    for (const frame of ex.stacktrace?.frames ?? []) delete frame.vars;
  }
  return event;
}

export const sentryEnabled = (env: Record<string, string | undefined> = process.env) => Boolean(env.SENTRY_DSN?.trim());

// Only these of Sentry's default integrations run. Left out on purpose: Console, RequestData,
// LocalVariables(Async), Pino, the AI SDK ones (Anthropic_AI, OpenAI…, which can record
// prompts) and the database ones. The crash handlers in index.ts report uncaught errors
// themselves (with an SMS), once, so OnUncaughtException and OnUnhandledRejection are out too.
const KEPT = new Set(['InboundFilters', 'FunctionToString', 'LinkedErrors', 'NodeSystemError', 'ContextLines', 'Context', 'Modules', 'Http', 'NodeFetch', 'Express']);

if (sentryEnabled()) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN!.trim(),
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
    release: process.env.RENDER_GIT_COMMIT || undefined,
    sendDefaultPii: false,
    includeLocalVariables: false,
    maxBreadcrumbs: 0,
    tracesSampleRate: 0,
    integrations: (defaults) => defaults.filter((i) => KEPT.has(i.name)),
    beforeBreadcrumb: () => null,
    beforeSend: (event) => scrubEvent(event),
  });
}

/** Records an error in Sentry, if it is on. Ids only in `tags`, never text. */
export function captureError(err: unknown, tags: Record<string, string> = {}): void {
  if (!sentryEnabled()) return;
  Sentry.withScope((scope) => {
    scope.setTags(tags);
    Sentry.captureException(err instanceof Error ? err : new Error(String(err)));
  });
}

/** Records a named problem (no exception) in Sentry, if it is on. */
export function captureProblem(message: string, tags: Record<string, string> = {}): void {
  if (!sentryEnabled()) return;
  Sentry.withScope((scope) => {
    scope.setTags(tags);
    Sentry.captureMessage(message, 'error');
  });
}

/** Waits up to `ms` for queued Sentry events to be sent. */
export async function flushSentry(ms = 2000): Promise<void> {
  if (sentryEnabled()) await Sentry.flush(ms).catch(() => undefined);
}

export { Sentry };
