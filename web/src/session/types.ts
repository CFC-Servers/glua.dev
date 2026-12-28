export type SessionState = "NEW" | "PROVISIONING" | "ACTIVE" | "CLOSED";

/** Result shape of the mcp* RPC methods, expected failures are values rather than thrown errors */
export type McpResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };
