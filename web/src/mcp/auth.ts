import { agentPlanLimits } from "@glua/shared";
import { sha256Hex } from "../utils";
import type { McpEnv } from "./env";

const TOUCH_INTERVAL_MS = 60 * 60_000;

export interface KeyContext {
  keyId: string;
  plan: string;
  limits: ReturnType<typeof agentPlanLimits>;
}

/** Resolves a Bearer glua_... header to its key row, null for anything missing, malformed, or revoked */
export async function authenticateKey(
  request: Request,
  env: McpEnv,
  ctx: ExecutionContext,
): Promise<KeyContext | null> {
  const auth = request.headers.get("Authorization");
  if (!auth?.startsWith("Bearer glua_")) return null;

  const key = auth.slice("Bearer ".length);
  if (key.length > 128) return null;

  const row = await env.ACCOUNT_DB.prepare(
    `SELECT api_keys.id AS id, users.plan AS plan, api_keys.last_used_at AS last_used_at
     FROM api_keys JOIN users ON users.id = api_keys.user_id
     WHERE api_keys.key_hash = ? AND api_keys.revoked_at IS NULL`,
  )
    .bind(await sha256Hex(key))
    .first<{ id: string; plan: string; last_used_at: number | null }>();

  if (!row) return null;

  // last_used_at is display data, one write an hour per key keeps D1 writes off the request path
  if (!row.last_used_at || Date.now() - row.last_used_at > TOUCH_INTERVAL_MS) {
    ctx.waitUntil(
      env.ACCOUNT_DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(Date.now(), row.id).run(),
    );
  }

  return { keyId: row.id, plan: row.plan, limits: agentPlanLimits(row.plan) };
}

/**
 * Counts a session start against the key's daily allowance, true means the start is allowed
 * The increment and read are one statement, so parallel starts can't both land under the limit
 */
export async function consumeDailySession(env: McpEnv, keyId: string, limit: number): Promise<boolean> {
  const row = await env.ACCOUNT_DB.prepare(
    `INSERT INTO key_usage (key_id, day, count) VALUES (?, date('now'), 1)
     ON CONFLICT (key_id, day) DO UPDATE SET count = count + 1
     RETURNING count`,
  )
    .bind(keyId)
    .first<{ count: number }>();

  if (!row) throw new Error("key_usage upsert returned no row");

  return row.count <= limit;
}

/** Gives the increment back when no session was actually delivered, so retrying against a full pool costs nothing */
export async function refundDailySession(env: McpEnv, keyId: string): Promise<void> {
  await env.ACCOUNT_DB.prepare(
    "UPDATE key_usage SET count = count - 1 WHERE key_id = ? AND day = date('now') AND count > 0",
  )
    .bind(keyId)
    .run();
}
