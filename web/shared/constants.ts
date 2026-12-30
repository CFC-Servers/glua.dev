export const VALID_SESSION_TYPES = ["public", "sixty-four", "prerelease", "dev"] as const;
export type SessionType = (typeof VALID_SESSION_TYPES)[number];

/** The page for a session: live console while it runs, saved logs and scripts afterwards */
export const sessionUrl = (sessionId: string) => `https://glua.dev/?session=${sessionId}`;

/** Header the frontend uses to pass the Turnstile token to /api/request-session */
export const TURNSTILE_TOKEN_HEADER = "X-Turnstile-Token";

export const MAX_SCRIPT_SIZE = 65_536;
export const MAX_SCRIPTS_PER_SESSION = 50;
export const MAX_SESSIONS_PER_IP = 2;

/** Timing for MCP agent sessions: much shorter than human ones, no extensions, closed quickly when idle */
export const AGENT_SESSION_TIMING = {
  /** How long an agent session lasts, there are no extensions */
  duration: 3 * 60_000,
  /** Sessions with no run_code call for this long are closed early */
  idleLimit: 60_000,
  /** How long start_session blocks before handing back a still-booting session, kept under common MCP client tool timeouts */
  startSessionWait: 45_000,
  /** run_code returns once the console has been quiet for this long */
  runQuietMs: 1_500,
  /** Ceiling on how long run_code waits for output */
  runMaxMs: 10_000,
} as const;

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
  trusted: {
    concurrentSessions: AGENT_CAPACITY.maxTotal,
    sessionsPerDay: 10_000,
  },
} as const satisfies Record<string, { concurrentSessions: number; sessionsPerDay: number }>;

export type AgentPlan = keyof typeof AGENT_PLAN_LIMITS;

export function agentPlanLimits(plan: string) {
  return AGENT_PLAN_LIMITS[plan as AgentPlan] ?? AGENT_PLAN_LIMITS.free;
}
