// Shared constants (session types, limits) live in @glua/shared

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
} as const;

/** Timing for MCP agent sessions: much shorter than human ones, no extensions, closed quickly when idle */
export const AGENT_SESSION_TIMING = {
  /** How long an agent session lasts, there are no extensions */
  duration: 5 * 60_000,
  /** Sessions with no run_code call for this long are closed early */
  idleLimit: 2 * 60_000,
  /** How long start_session blocks before handing back a still-booting session, kept under common MCP client tool timeouts */
  startSessionWait: 45_000,
  /** run_code returns once the console has been quiet for this long */
  runQuietMs: 1_500,
  /** Ceiling on how long run_code waits for output */
  runMaxMs: 10_000,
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

/** Dedicated capacity pool for MCP agent sessions, separate from the web pool */
export const AGENT_CAPACITY = {
  maxTotal: 4,
} as const;

/** Per-key limits by account plan */
export const AGENT_PLAN_LIMITS = {
  free: {
    concurrentSessions: 1,
    sessionsPerDay: 20,
  },
} as const satisfies Record<string, { concurrentSessions: number; sessionsPerDay: number }>;

export type AgentPlan = keyof typeof AGENT_PLAN_LIMITS;

export function agentPlanLimits(plan: string) {
  return AGENT_PLAN_LIMITS[plan as AgentPlan] ?? AGENT_PLAN_LIMITS.free;
}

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
