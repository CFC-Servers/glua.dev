// Shared constants (session types, limits) live in @glua/shared
import { AGENT_SESSION_TIMING } from "@glua/shared";

/** Header the container agent uses to prove it owns the session on the /ws/agent handshake */
export const AGENT_TOKEN_HEADER = "X-Agent-Token";

export const MAX_START_RETRIES = 3;

export const SESSION_TIMING = {
  /** How long a fresh session lasts */
  duration: 10 * 60_000,
  /** Absolute ceiling, extensions can't push past this */
  hardLimit: 15 * 60_000,
  /** Time added when a user requests an extension */
  extension: 5 * 60_000,
  /** Show the "need more time?" prompt when this much time is left */
  extensionThreshold: 2 * 60_000,
  /** How often we ping the container and flush logs to R2 */
  activityPing: 30_000,
  /** Ceiling on the whole PROVISIONING phase, retries included */
  provisioningBudget: 150_000,
  /** Pause between start attempts while Cloudflare has no container instance to give us */
  noInstanceRetryDelay: 3_000,
} as const;

export interface SessionProfile {
  duration: number;
  extensions: boolean;
  /** null means sessions are never closed for inactivity */
  idleLimit: number | null;
}

/** The timing rules a session runs under, selected by how it was opened */
export const SESSION_PROFILES = {
  web: { duration: SESSION_TIMING.duration, extensions: true, idleLimit: null },
  mcp: { duration: AGENT_SESSION_TIMING.duration, extensions: false, idleLimit: AGENT_SESSION_TIMING.idleLimit },
} as const satisfies Record<string, SessionProfile>;

export const QUEUE_TIMING = {
  /** Queue entries older than this are garbage-collected */
  entryTtl: 5 * 60_000,
  /** Resolved tickets stick around this long for the client to claim */
  resolvedTtl: 2 * 60_000,
  /** Alarm interval for TTL cleanup */
  cleanupInterval: 30_000,
} as const;

export const CAPACITY = {
  maxTotal: 12,
  maxPerType: {
    public: 10,
    "sixty-four": 5,
    prerelease: 2,
    dev: 2,
  },
} as const satisfies { maxTotal: number; maxPerType: Record<string, number> };
