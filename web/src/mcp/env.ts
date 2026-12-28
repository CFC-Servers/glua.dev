import type { SessionManager } from "../queue/manager";
import type { BaseSession } from "../session/base";

/** Cloudflare Worker bindings for mcp.glua.dev */
export interface McpEnv {
  /** Session DOs, bound cross-worker into glua-dev via script_name */
  GMOD_PUBLIC: DurableObjectNamespace<BaseSession>;
  GMOD_SIXTYFOUR: DurableObjectNamespace<BaseSession>;
  GMOD_PRERELEASE: DurableObjectNamespace<BaseSession>;
  GMOD_DEV: DurableObjectNamespace<BaseSession>;

  /** The glua-dev worker's SessionManager singleton, also bound cross-worker */
  SESSION_MANAGER: DurableObjectNamespace<SessionManager>;

  /** Same glua-accounts database the main worker uses for keys and usage */
  ACCOUNT_DB: D1Database;
}
