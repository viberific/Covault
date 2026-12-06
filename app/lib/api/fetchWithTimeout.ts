// app/lib/api/fetchWithTimeout.ts
//
// Every request to the database gives up after a while.
//
// `fetch` has no time limit of its own. On a phone moving between towers a
// request can sit unanswered for minutes, and everything waiting on it waits
// too: an Accept in Review stayed in its "filing" state, a settings save never
// reported either way. Giving up turns that into the ordinary failure every
// caller already handles — an error message and the screen put back.
//
// A request abandoned this way may still have reached the database. Callers
// already treat a thrown request as "not saved" and reload what the database
// holds afterwards, which is what shows the truth either way.

/** Long enough for a slow mobile connection, short enough that someone is still looking. */
export const REQUEST_TIMEOUT_MS = 20_000;

export function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  // A caller with its own signal keeps control of cancelling it. Combining
  // the two needs AbortSignal.any, which the oldest WebView this app supports
  // does not have.
  if (init.signal) return fetch(input, init);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
}
