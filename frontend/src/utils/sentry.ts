import * as Sentry from '@sentry/react';
import type { ErrorEvent } from '@sentry/react';

/**
 * Error tracking in the browser. Loaded only when VITE_SENTRY_DSN is set at build
 * time, and only after the app has started (main.tsx), so it never slows the first page.
 *
 * Student text stays with Anthropic: an event carries the error's type, a shortened
 * message, the stack trace and the browser, never page text, typed text, request
 * bodies, breadcrumbs, users, query strings or share links. No replay, no tracing.
 */

const MAX_TEXT = 300;
const PHONE = /\+?\b233\d{9}\b|\b0[25]\d{8}\b/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

const cut = (s: string | undefined) => {
  if (!s) return s;
  const safe = s.replace(PHONE, '[phone]').replace(EMAIL, '[email]');
  return safe.length > MAX_TEXT ? `${safe.slice(0, MAX_TEXT)}…` : safe;
};

/** Drops the query and hides long path parts (ids, share-link tokens). */
export const safeUrl = (url: string | undefined) => url?.split(/[?#]/)[0].replace(/\/[\w-]{16,}(?=\/|$)/g, '/:id');

export function scrubEvent<T extends ErrorEvent>(event: T): T {
  if (event.request) event.request = { url: safeUrl(event.request.url), headers: { 'User-Agent': event.request.headers?.['User-Agent'] ?? '' } };
  delete event.user;
  delete event.extra;
  delete event.breadcrumbs;
  if (event.message) event.message = cut(event.message);
  for (const ex of event.exception?.values ?? []) {
    ex.value = cut(ex.value);
    for (const frame of ex.stacktrace?.frames ?? []) {
      delete frame.vars;
      frame.abs_path = safeUrl(frame.abs_path);
      frame.filename = safeUrl(frame.filename);
    }
  }
  return event;
}

// Left out on purpose: Breadcrumbs (clicks, console, requests) and BrowserSession.
const KEPT = new Set(['InboundFilters', 'FunctionToString', 'BrowserApiErrors', 'GlobalHandlers', 'LinkedErrors', 'Dedupe', 'HttpContext']);

export function initSentry(dsn: string): void {
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    release: import.meta.env.VITE_RELEASE || undefined,
    sendDefaultPii: false,
    maxBreadcrumbs: 0,
    tracesSampleRate: 0,
    integrations: (defaults) => defaults.filter((i) => KEPT.has(i.name)),
    beforeBreadcrumb: () => null,
    beforeSend: (event) => scrubEvent(event),
  });
}
