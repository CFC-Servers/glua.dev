import { TURNSTILE_TOKEN_HEADER } from "@glua/shared";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** Siteverify tokens are capped at 2048 chars, anything longer is garbage by definition */
const MAX_TOKEN_LENGTH = 2048;

export type TurnstileVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Validates the request's Turnstile token against the siteverify API
 *
 * Fails closed: a missing token, a rejected token, or an unreachable siteverify all return ok: false
 * Tokens are single-use, so the frontend must reset its widget after every attempt
 */
export async function verifyTurnstileToken(secret: string, request: Request): Promise<TurnstileVerdict> {
  const token = request.headers.get(TURNSTILE_TOKEN_HEADER);
  if (!token || token.length > MAX_TOKEN_LENGTH) {
    return { ok: false, reason: "missing-or-malformed-token" };
  }

  const body = new URLSearchParams({ secret, response: token });
  const remoteip = request.headers.get("CF-Connecting-IP");
  if (remoteip) body.set("remoteip", remoteip);

  let result: { success?: boolean; "error-codes"?: string[] };
  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      return { ok: false, reason: `siteverify-http-${response.status}` };
    }

    result = await response.json();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[turnstile] siteverify call failed: ${msg}`);
    return { ok: false, reason: "siteverify-unreachable" };
  }

  if (!result.success) {
    return { ok: false, reason: result["error-codes"]?.join(",") || "rejected" };
  }

  return { ok: true };
}
