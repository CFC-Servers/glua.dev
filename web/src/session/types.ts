export type SessionState = "NEW" | "PROVISIONING" | "ACTIVE" | "CLOSED";

/** How a run_code call ended: the output settled, hit the time limit, never started, or the session closed under it */
export type RunOutcome = "done" | "still_printing" | "not_started" | "session_closed";

export interface McpStatus {
  state: SessionState;
  /** ACTIVE only means the container connected, this is when GMod can run scripts */
  ready: boolean;
  endTime: number | null;
  gameVersion: string | null;
}

/** Result shape of the mcp* RPC methods, expected failures are values rather than thrown errors */
export type McpResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };
