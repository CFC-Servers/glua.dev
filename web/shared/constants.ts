export const VALID_SESSION_TYPES = ["public", "sixty-four", "prerelease", "dev"] as const;
export type SessionType = (typeof VALID_SESSION_TYPES)[number];

/** Header the frontend uses to pass the Turnstile token to /api/request-session */
export const TURNSTILE_TOKEN_HEADER = "X-Turnstile-Token";

export const MAX_SCRIPT_SIZE = 65_536;
export const MAX_SCRIPTS_PER_SESSION = 50;
export const MAX_SESSIONS_PER_IP = 2;
