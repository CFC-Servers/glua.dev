import type { SessionManager } from "./queue/manager";
import type { BaseSession } from "./session/base";

/** Cloudflare Worker bindings for glua.dev */
export interface Env {
  /** Session DOs, one namespace per GMod branch */
  GMOD_PUBLIC: DurableObjectNamespace<BaseSession>;
  GMOD_SIXTYFOUR: DurableObjectNamespace<BaseSession>;
  GMOD_PRERELEASE: DurableObjectNamespace<BaseSession>;
  GMOD_DEV: DurableObjectNamespace<BaseSession>;

  /** Global singleton that manages session allocation and the waiting queue */
  SESSION_MANAGER: DurableObjectNamespace<SessionManager>;

  /** Stores session logs and script history */
  LOG_BUCKET: R2Bucket;

  /** Static frontend assets, used as the SPA fallback for unmatched paths */
  ASSETS: Fetcher;

  /** When set, fires Discord webhook notifications for observability */
  DISCORD_WEBHOOK_URL?: string;

  /** Bearer token required to call /api/broadcast, matches GLUA_BROADCAST_TOKEN in .env */
  BROADCAST_TOKEN?: string;

  /** Turnstile secret for siteverify, session requests are refused when unset */
  TURNSTILE_SECRET?: string;

  /** Accounts and API keys for the service-wide identity layer */
  ACCOUNT_DB: D1Database;

  /** GitHub OAuth app credentials, account routes 503 when unset */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;

  /** HMAC key for signing session cookies, account routes 503 when unset */
  SESSION_SECRET?: string;
}
