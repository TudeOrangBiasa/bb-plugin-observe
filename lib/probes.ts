/**
 * Service-monitor probing: one pure-ish helper the guard loop calls.
 *
 * `probeOne` does exactly one HTTP GET with a hard timeout and reports the
 * outcome as data; it never throws, so a hanging or refusing target cannot
 * take the guard loop down with it. Recording the result (and any state
 * transition) is the caller's job, in `Store.recordProbeResult`.
 *
 * Probe URLs are user-supplied homelab targets by design: private and
 * loopback addresses are allowed, since monitoring a LAN service is the
 * point. What is refused at this boundary is everything that is not a plain
 * http(s) URL, and URLs with embedded credentials (they would leak into
 * logs, the activity feed, and every panel that renders the monitor).
 */

export interface ProbeTarget {
  url: string;
  timeoutSec: number;
  expectedMin: number;
  expectedMax: number;
}

export interface ProbeOutcome {
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  /** Null on a completed HTTP response; truncated error text otherwise. */
  error: string | null;
}

export const PROBE_ERROR_MAX_CHARS = 200;
export const MONITOR_URL_MAX_CHARS = 2048;

export function truncateProbeError(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= PROBE_ERROR_MAX_CHARS ? flat : flat.slice(0, PROBE_ERROR_MAX_CHARS);
}

/**
 * Validate a user-supplied monitor URL. Returns an error message, or null
 * when the URL is acceptable: parseable, http/https, no embedded
 * credentials, bounded length. Shared by the zod boundary schema, the
 * store's defensive checks, and `probeOne`.
 */
export function validateMonitorUrl(value: unknown): string | null {
  if (typeof value !== "string") return "Monitor URL must be a string.";
  const trimmed = value.trim();
  if (trimmed.length === 0) return "Monitor URL is required.";
  if (trimmed.length > MONITOR_URL_MAX_CHARS) {
    return `Monitor URL is too long (max ${MONITOR_URL_MAX_CHARS} characters).`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "Monitor URL is not a valid URL.";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "Monitor URL must use http or https.";
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return "Monitor URL must not contain embedded credentials.";
  }
  if (parsed.hostname === "") return "Monitor URL must include a host.";
  return null;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Probe one target once.
 *
 * Redirects are followed (fetch default), latency is wall time from just
 * before the request to just after the response headers arrive, and the
 * outcome is `ok` exactly when the status lands in the expected range.
 * Network errors and timeouts are `ok: false` with `statusCode: null`.
 * This function never rejects.
 */
export async function probeOne(
  target: ProbeTarget,
  fetchImpl: FetchFn = fetch,
): Promise<ProbeOutcome> {
  const urlError = validateMonitorUrl(target.url);
  if (urlError !== null) {
    return { ok: false, statusCode: null, latencyMs: 0, error: truncateProbeError(urlError) };
  }
  const timeoutMs = Math.max(1, Math.round(target.timeoutSec * 1000));
  const controller = new AbortController();
  const started = performance.now();
  const elapsed = (): number => Math.max(0, Math.round(performance.now() - started));
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(target.url.trim(), {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
    });
    const latencyMs = elapsed();
    // The body is never read: status and latency are the probe. Cancel so
    // the socket is released instead of held open by an unread stream.
    try {
      await response.body?.cancel();
    } catch {
      // A body that refuses to cancel does not change the outcome.
    }
    const ok = response.status >= target.expectedMin && response.status <= target.expectedMax;
    return { ok, statusCode: response.status, latencyMs, error: null };
  } catch (cause) {
    const latencyMs = elapsed();
    const timedOut =
      controller.signal.aborted ||
      (cause instanceof Error && (cause.name === "AbortError" || /abort|timed out|timeout/i.test(cause.message)));
    const raw =
      cause instanceof Error ? cause.message : String(cause);
    return {
      ok: false,
      statusCode: null,
      latencyMs,
      error: truncateProbeError(timedOut ? `timeout after ${target.timeoutSec}s` : raw || "probe failed"),
    };
  } finally {
    clearTimeout(timer);
  }
}
