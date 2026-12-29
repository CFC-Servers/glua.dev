import { AGENT_SESSION_TIMING, type SessionType, VALID_SESSION_TYPES } from "@glua/shared";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { RequestContext } from "../observability";
import { managerStub, sessionStub } from "../utils";
import { consumeDailySession, type KeyContext, refundDailySession } from "./auth";
import type { McpEnv } from "./env";

const BRANCH_DESCRIPTIONS: Record<SessionType, string> = {
  public: "The current live GMod build, what almost every player and server runs",
  "sixty-four": "The 64-bit beta branch (x86-64)",
  prerelease: "The next update, before it ships to the public branch",
  dev: "The bleeding-edge development branch",
};

const STATUS_POLL_INTERVAL = 2_000;

/** Sent to every connecting agent as the server's general usage guide, the per-tool descriptions cover the details */
const INSTRUCTIONS = [
  "glua.dev runs Lua on a real Garry's Mod dedicated server, so you can check GLua by running it instead of guessing.",
  "Workflow: start_session, then run_code as many times as you need, then end_session. If start_session says the server is still booting, poll session_status until it reports ACTIVE.",
  `Sessions are short: ${AGENT_SESSION_TIMING.duration / 60_000} minutes in total, and they close after ${AGENT_SESSION_TIMING.idleLimit / 60_000} minute without a run_code call. Write your code before you start a session, and end the session as soon as you are done.`,
  "Code runs in the server realm. State persists between run_code calls in the same session, so a global set in one call can be read in the next.",
  `run_code returns once the console has been quiet for ${AGENT_SESSION_TIMING.runQuietMs / 1000} seconds. Output from timers, hooks, or anything else that prints later is not in that response: read it with read_console, which also works after the session has closed.`,
].join("\n");

function text(body: string) {
  return { content: [{ type: "text" as const, text: body }] };
}

const errorText = (body: string) => ({ ...text(body), isError: true });

const minutesLeft = (endTime: number | null) => (endTime ? Math.round((endTime - Date.now()) / 60_000) : null);

/** Agents get ids like public:uuid, carrying the branch means no lookup is needed to find the session's DO */
function parseSessionId(id: string): { branch: SessionType; sessionId: string } | null {
  const sep = id.indexOf(":");
  if (sep === -1) return null;

  const branch = id.slice(0, sep) as SessionType;
  if (!VALID_SESSION_TYPES.includes(branch)) return null;

  return { branch, sessionId: id.slice(sep + 1) };
}

export function createGluaServer(env: McpEnv, key: KeyContext, requestContext: RequestContext): McpServer {
  const server = new McpServer({ name: "glua.dev", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  const sessionFor = (id: string) => {
    const parsed = parseSessionId(id);

    return parsed ? sessionStub(env, parsed.branch, parsed.sessionId) : null;
  };

  server.registerTool(
    "list_branches",
    {
      description:
        "List the GMod branches you can start a session on. Each session is a real dedicated Garry's Mod server.",
    },
    async () => {
      const lines = VALID_SESSION_TYPES.map((branch) => `- ${branch}: ${BRANCH_DESCRIPTIONS[branch]}`);

      return text(`Available branches:\n${lines.join("\n")}\n\nMost code should be tested on "public".`);
    },
  );

  server.registerTool(
    "start_session",
    {
      description:
        `Boot a real GMod server and get a session id for run_code. Waits up to ${AGENT_SESSION_TIMING.startSessionWait / 1000}s; if the server is still booting it returns the session id anyway, poll session_status until ACTIVE. ` +
        `Sessions last ${AGENT_SESSION_TIMING.duration / 60_000} minutes and close after ${AGENT_SESSION_TIMING.idleLimit / 60_000} minutes without a run_code call, so start one right before you need it and end it when you're done.`,
      inputSchema: {
        branch: z.enum(VALID_SESSION_TYPES).default("public").describe("GMod branch to run, see list_branches"),
      },
    },
    async ({ branch }) => {
      const allowed = await consumeDailySession(env, key.keyId, key.limits.sessionsPerDay);
      if (!allowed) {
        return errorText(
          `Daily session limit reached (${key.limits.sessionsPerDay}/day on the ${key.plan} plan). The counter resets at midnight UTC.`,
        );
      }

      const grant = await managerStub(env).requestMcpSession(branch, key.keyId, key.limits.concurrentSessions);

      if (grant.status !== "READY") {
        await refundDailySession(env, key.keyId);

        if (grant.status === "KEY_CONCURRENT_LIMIT") {
          return errorText(
            `This key already has ${key.limits.concurrentSessions} active session(s), the maximum for the ${key.plan} plan. Call end_session on the old one first, or wait for it to expire.`,
          );
        }

        return errorText("All agent capacity is in use right now. Retry in a minute or two.");
      }

      const agentSessionId = `${branch}:${grant.sessionId}`;
      const stub = sessionStub(env, branch, grant.sessionId);

      try {
        const started = await stub.mcpStart(key.keyId, requestContext);
        if (!started.ok) {
          throw new Error(started.error);
        }

        const deadline = Date.now() + AGENT_SESSION_TIMING.startSessionWait;
        while (Date.now() < deadline) {
          await scheduler.wait(STATUS_POLL_INTERVAL);

          const status = await stub.mcpStatus(key.keyId);
          if (!status.ok) {
            throw new Error(status.error);
          }

          if (status.state === "ACTIVE") {
            return text(
              `Session ready.\nsession_id: ${agentSessionId}\nbranch: ${branch}\n` +
                `expires: in about ${minutesLeft(status.endTime) ?? "?"} minutes\n` +
                `Run Lua with run_code and call end_session when you're done so the slot frees up.`,
            );
          }

          if (status.state === "CLOSED") {
            await refundDailySession(env, key.keyId);

            return errorText(
              "The server failed to boot (this is a glua.dev problem, not yours). It was not counted against your daily limit, try start_session again.",
            );
          }
        }

        return text(
          `The server is still booting.\nsession_id: ${agentSessionId}\nbranch: ${branch}\n` +
            `Poll session_status every few seconds until it reports ACTIVE, then use run_code.`,
        );
      } catch (e) {
        console.error(`[mcp] start_session failed for ${agentSessionId}:`, e);
        // The DO never bound our key, so close would be refused: release the manager slot directly
        await Promise.all([
          refundDailySession(env, key.keyId),
          managerStub(env)
            .sessionClosed(grant.sessionId)
            .catch((err) => console.error(`[mcp] failed to release slot for ${agentSessionId}:`, err)),
        ]);

        return errorText(
          "Could not start the session. It was not counted against your daily limit, try start_session again.",
        );
      }
    },
  );

  server.registerTool(
    "session_status",
    {
      description: "Check whether a booting session is ready. Use after start_session returns a still-booting session.",
      inputSchema: {
        session_id: z.string().describe("A session id from start_session"),
      },
    },
    async ({ session_id }) => {
      const stub = sessionFor(session_id);
      if (!stub) return errorText("Unrecognized session id, use the exact id start_session returned.");

      const status = await stub.mcpStatus(key.keyId);
      if (!status.ok) {
        return errorText("No active session with that id. It closed or never finished booting, start a new one.");
      }

      if (status.state === "ACTIVE") {
        return text(`ACTIVE, expires in about ${minutesLeft(status.endTime) ?? "?"} minutes. Run Lua with run_code.`);
      }

      if (status.state === "CLOSED") {
        return errorText("The session closed. Start a new one.");
      }

      return text(`Still booting (${status.state}). Check again in a few seconds.`);
    },
  );

  server.registerTool(
    "run_code",
    {
      description:
        "Run Lua server-side in an active session and get the console output it produced. Use print() to inspect values. " +
        `It returns once the console has been quiet for ${AGENT_SESSION_TIMING.runQuietMs / 1000}s, so output from timers and hooks that fire later is not in the response: get it with read_console.`,
      inputSchema: {
        session_id: z.string().describe("A session id from start_session"),
        code: z.string().describe("Lua source to execute in the server realm"),
        name: z.string().optional().describe("Optional script name, shows up in the session history"),
      },
    },
    async ({ session_id, code, name }) => {
      const stub = sessionFor(session_id);
      if (!stub) return errorText("Unrecognized session id, use the exact id start_session returned.");

      const result = await stub.mcpRun(key.keyId, code, name);
      if (!result.ok) {
        return errorText(result.error);
      }

      const output = result.output.trim() ? result.output : "(no console output)";

      return text(result.timedOut ? `${output}\n\n[output still flowing after 10s, truncated]` : output);
    },
  );

  server.registerTool(
    "read_console",
    {
      description:
        "Read the end of a session's console log: everything the server printed, including output that arrived after a run_code call returned. Works on a closed session too.",
      inputSchema: {
        session_id: z.string().describe("A session id from start_session"),
        tail: z.number().int().min(1).max(1000).default(100).describe("How many lines to return, counted from the end"),
      },
    },
    async ({ session_id, tail }) => {
      const stub = sessionFor(session_id);
      if (!stub) return errorText("Unrecognized session id, use the exact id start_session returned.");

      const result = await stub.mcpLogs(key.keyId, tail);
      if (!result.ok) {
        return errorText(result.error);
      }

      const output = result.output.trim() ? result.output : "(the console is empty)";

      return text(result.omitted > 0 ? `[${result.omitted} earlier lines not shown]\n${output}` : output);
    },
  );

  server.registerTool(
    "end_session",
    {
      description: "Close a session and free its server slot. Always call this when you're done testing.",
      inputSchema: {
        session_id: z.string().describe("A session id from start_session"),
      },
    },
    async ({ session_id }) => {
      const stub = sessionFor(session_id);
      if (!stub) return errorText("Unrecognized session id, use the exact id start_session returned.");

      const result = await stub.mcpClose(key.keyId);
      if (!result.ok) {
        return errorText(result.error);
      }

      return text("Session closed.");
    },
  );

  return server;
}
