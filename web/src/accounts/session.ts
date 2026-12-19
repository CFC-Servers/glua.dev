const SESSION_COOKIE = "glua_session";
const STATE_COOKIE = "glua_oauth_state";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const STATE_TTL_SECONDS = 600;

export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function fromBase64url(s: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    usage,
  ]);
}

async function sign(secret: string, payload: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), new TextEncoder().encode(payload));

  return base64url(new Uint8Array(sig));
}

async function verifySignature(secret: string, payload: string, sig: string): Promise<boolean> {
  const sigBytes = fromBase64url(sig);
  if (!sigBytes) return false;

  return crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), sigBytes, new TextEncoder().encode(payload));
}

function parseCookies(request: Request): Map<string, string> {
  const cookies = new Map<string, string>();
  const header = request.headers.get("Cookie");
  if (!header) return cookies;

  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    cookies.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }

  return cookies;
}

/** Scopes the cookie to .glua.dev in production so future subdomains share auth */
function cookieAttributes(url: URL, maxAgeSeconds: number): string {
  const attrs = ["Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSeconds}`];
  if (url.protocol === "https:") attrs.push("Secure");
  if (url.hostname === "glua.dev" || url.hostname.endsWith(".glua.dev")) attrs.push("Domain=.glua.dev");

  return attrs.join("; ");
}

export async function createSessionCookie(secret: string, userId: string, url: URL): Promise<string> {
  const expires = Date.now() + SESSION_TTL_MS;
  const payload = `${userId}.${expires}`;
  const sig = await sign(secret, payload);

  return `${SESSION_COOKIE}=${payload}.${sig}; ${cookieAttributes(url, SESSION_TTL_MS / 1000)}`;
}

export function clearSessionCookie(url: URL): string {
  return `${SESSION_COOKIE}=; ${cookieAttributes(url, 0)}`;
}

/** Returns the session's user id, or null for a missing, malformed, expired, or tampered cookie */
export async function readSessionUserId(secret: string, request: Request): Promise<string | null> {
  const raw = parseCookies(request).get(SESSION_COOKIE);
  if (!raw) return null;

  const lastDot = raw.lastIndexOf(".");
  if (lastDot === -1) return null;

  const payload = raw.slice(0, lastDot);
  const sig = raw.slice(lastDot + 1);
  if (!(await verifySignature(secret, payload, sig))) return null;

  const [userId, expiresStr] = payload.split(".");
  if (!userId || !expiresStr) return null;
  if (Date.now() > Number(expiresStr)) return null;

  return userId;
}

export function createStateCookie(url: URL): { state: string; cookie: string } {
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));

  return { state, cookie: `${STATE_COOKIE}=${state}; ${cookieAttributes(url, STATE_TTL_SECONDS)}` };
}

export function readStateCookie(request: Request): string | null {
  return parseCookies(request).get(STATE_COOKIE) ?? null;
}

export function clearStateCookie(url: URL): string {
  return `${STATE_COOKIE}=; ${cookieAttributes(url, 0)}`;
}
