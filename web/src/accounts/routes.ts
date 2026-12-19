import type { Env } from "../env";
import { exchangeCodeForToken, fetchGithubUser, type GithubUser, githubAuthorizeUrl } from "./github";
import {
  base64url,
  clearSessionCookie,
  clearStateCookie,
  createSessionCookie,
  createStateCookie,
  readSessionUserId,
  readStateCookie,
} from "./session";

const MAX_ACTIVE_KEYS = 3;

interface UserRow {
  id: string;
  github_login: string;
  plan: string;
}

interface KeyRow {
  id: string;
  key_suffix: string;
  label: string | null;
  created_at: number;
  last_used_at: number | null;
}

async function sha256Hex(value: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function isAccountRoute(pathname: string): boolean {
  return pathname.startsWith("/auth/") || pathname === "/api/account" || pathname.startsWith("/api/account/");
}

export async function handleAccountRoute(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (!env.SESSION_SECRET) {
    console.error("[auth] SESSION_SECRET is not set");
    return Response.json({ error: "Accounts are unavailable" }, { status: 503 });
  }

  const sessionSecret = env.SESSION_SECRET;

  if (url.pathname === "/auth/login" || url.pathname === "/auth/callback") {
    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
      console.error("[auth] GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET not configured");
      return Response.json({ error: "Accounts are unavailable" }, { status: 503 });
    }

    const config: OAuthConfig = {
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
      sessionSecret,
      redirectUri: `${url.origin}/auth/callback`,
    };

    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });

    return url.pathname === "/auth/login" ? handleLogin(url, config) : handleCallback(request, url, env, config);
  }

  switch (`${request.method} ${url.pathname}`) {
    case "POST /auth/logout": {
      return Response.json({ ok: true }, { headers: { "Set-Cookie": clearSessionCookie(url) } });
    }
    case "GET /api/account":
      return withUser(request, env, sessionSecret, handleGetAccount);
    case "POST /api/account/keys":
      return withUser(request, env, sessionSecret, handleCreateKey);
    default: {
      const keyId = url.pathname.match(/^\/api\/account\/keys\/([0-9a-f-]+)$/)?.[1];

      if (keyId && request.method === "DELETE") {
        return withUser(request, env, sessionSecret, (_req, e, userId) => handleRevokeKey(e, userId, keyId));
      }

      return new Response("Not found", { status: 404 });
    }
  }
}

interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
  redirectUri: string;
}

function redirect(url: URL, to: string, headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 302, headers: { Location: new URL(to, url.origin).toString(), ...headers } });
}

function handleLogin(url: URL, config: OAuthConfig): Response {
  const { state, cookie } = createStateCookie(url);

  return new Response(null, {
    status: 302,
    headers: {
      Location: githubAuthorizeUrl(config.clientId, config.redirectUri, state),
      "Set-Cookie": cookie,
    },
  });
}

async function handleCallback(request: Request, url: URL, env: Env, config: OAuthConfig): Promise<Response> {
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expectedState = readStateCookie(request);

  if (!code || !state || !expectedState || state !== expectedState) {
    return redirect(url, "/account?error=login-failed", { "Set-Cookie": clearStateCookie(url) });
  }

  const token = await exchangeCodeForToken(config.clientId, config.clientSecret, code, config.redirectUri);
  const githubUser = token ? await fetchGithubUser(token) : null;
  if (!githubUser) {
    return redirect(url, "/account?error=login-failed", { "Set-Cookie": clearStateCookie(url) });
  }

  const userId = await upsertUser(env, githubUser);

  const headers = new Headers({ Location: new URL("/account", url.origin).toString() });
  headers.append("Set-Cookie", await createSessionCookie(config.sessionSecret, userId, url));
  headers.append("Set-Cookie", clearStateCookie(url));

  return new Response(null, { status: 302, headers });
}

/** Returns the user's id, creating the row on first sign-in and refreshing their login otherwise */
async function upsertUser(env: Env, githubUser: GithubUser): Promise<string> {
  const row = await env.ACCOUNT_DB.prepare(
    `INSERT INTO users (id, github_id, github_login, plan, created_at)
     VALUES (?, ?, ?, 'free', ?)
     ON CONFLICT (github_id) DO UPDATE SET github_login = excluded.github_login
     RETURNING id`,
  )
    .bind(crypto.randomUUID(), githubUser.id, githubUser.login, Date.now())
    .first<{ id: string }>();

  if (!row) throw new Error("upsertUser returned no row");

  return row.id;
}

async function withUser(
  request: Request,
  env: Env,
  sessionSecret: string,
  handler: (request: Request, env: Env, userId: string) => Promise<Response>,
): Promise<Response> {
  const userId = await readSessionUserId(sessionSecret, request);
  if (!userId) return Response.json({ error: "Not signed in" }, { status: 401 });

  const user = await env.ACCOUNT_DB.prepare("SELECT id FROM users WHERE id = ?").bind(userId).first<{ id: string }>();
  if (!user) return Response.json({ error: "Not signed in" }, { status: 401 });

  return handler(request, env, userId);
}

async function handleGetAccount(_request: Request, env: Env, userId: string): Promise<Response> {
  const user = await env.ACCOUNT_DB.prepare("SELECT id, github_login, plan FROM users WHERE id = ?")
    .bind(userId)
    .first<UserRow>();

  const keys = await env.ACCOUNT_DB.prepare(
    "SELECT id, key_suffix, label, created_at, last_used_at FROM api_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at",
  )
    .bind(userId)
    .all<KeyRow>();

  return Response.json({
    login: user?.github_login,
    plan: user?.plan,
    keys: keys.results.map((k) => ({
      id: k.id,
      suffix: k.key_suffix,
      label: k.label,
      createdAt: k.created_at,
      lastUsedAt: k.last_used_at,
    })),
  });
}

async function handleCreateKey(request: Request, env: Env, userId: string): Promise<Response> {
  const body = await request.json<{ label?: string }>().catch(() => ({}) as { label?: string });
  const label = typeof body.label === "string" ? body.label.slice(0, 64) : null;

  const key = `glua_${base64url(crypto.getRandomValues(new Uint8Array(24)))}`;
  const id = crypto.randomUUID();

  const result = await env.ACCOUNT_DB.prepare(
    `INSERT INTO api_keys (id, user_id, key_hash, key_suffix, label, created_at)
     SELECT ?, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM api_keys WHERE user_id = ? AND revoked_at IS NULL) < ?`,
  )
    .bind(id, userId, await sha256Hex(key), key.slice(-4), label, Date.now(), userId, MAX_ACTIVE_KEYS)
    .run();

  // Nothing inserted means the WHERE clause stopped us: the user already has the max number of keys
  if (result.meta.changes === 0) {
    return Response.json({ error: `Limit of ${MAX_ACTIVE_KEYS} active keys reached` }, { status: 409 });
  }

  // The only time the full key is ever returned, we store just the hash
  return Response.json({ id, key, label, suffix: key.slice(-4) }, { status: 201 });
}

async function handleRevokeKey(env: Env, userId: string, keyId: string): Promise<Response> {
  const result = await env.ACCOUNT_DB.prepare(
    "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
  )
    .bind(Date.now(), keyId, userId)
    .run();

  if (result.meta.changes === 0) {
    return Response.json({ error: "Key not found" }, { status: 404 });
  }

  return Response.json({ ok: true });
}
