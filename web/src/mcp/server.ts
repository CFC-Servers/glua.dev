import { AGENT_SESSION_TIMING, type SessionType, sessionUrl, VALID_SESSION_TYPES } from "@glua/shared";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { RequestContext } from "../observability";
import type { BranchBuilds } from "../queue/types";
import type { RunOutcome } from "../session/types";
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

const SESSION_MINUTES = AGENT_SESSION_TIMING.duration / 60_000;
const IDLE_SECONDS = AGENT_SESSION_TIMING.idleLimit / 1000;
const QUIET_SECONDS = AGENT_SESSION_TIMING.runQuietMs / 1000;
const RUN_MAX_SECONDS = AGENT_SESSION_TIMING.runMaxMs / 1000;

const UNKNOWN_SESSION_ID = "Unrecognized session id, use the exact id start_session returned.";

const OUTCOME_NOTES: Record<RunOutcome, string | null> = {
  done: null,
  still_printing: `[still printing after ${RUN_MAX_SECONDS}s, get the rest with read_console]`,
  not_started: `[the server had not started this script after ${RUN_MAX_SECONDS}s, it may be stuck on an earlier one. Check read_console]`,
  session_closed: "[the session closed while this was running, read_console has the full log]",
};

/** Sent to every connecting agent as the server's general usage guide, the per-tool descriptions cover the details */
function instructionsFor({ limits, plan }: KeyContext): string {
  const oneAtATime = limits.concurrentSessions === 1;

  return [
    "glua.dev runs Lua on a real Garry's Mod dedicated server, so you can check GLua by running it instead of guessing.",
    "Workflow: start_session, then run_code as many times as you need, then end_session. If start_session says the server is still booting, poll session_status until it reports ACTIVE.",
    `Limits for this key (${plan} plan): ${limits.concurrentSessions} session${oneAtATime ? "" : "s"} open at a time, ${limits.sessionsPerDay} per day.${oneAtATime ? " To test several branches, go one by one: end each session before you start the next." : ""}`,
    `Sessions are short: ${SESSION_MINUTES} minutes in total, and they close after ${IDLE_SECONDS} seconds without a run_code call. Write your code before you start a session, and end the session as soon as you are done.`,
    "Every session has a log page at https://glua.dev/?session=<uuid>, with its console output and the scripts it ran. start_session and end_session return the link, and it keeps working after the session ends. Give it to the user when they want to see the results.",
    "Code runs in the server realm. State persists between run_code calls in the same session, so a global set in one call can be read in the next.",
    `run_code returns once the console has been quiet for ${QUIET_SECONDS} seconds. Output from timers, hooks, or anything else that prints later is not in that response: read it with read_console, which also works after the session has closed.`,
  ].join("\n");
}

function text(body: string) {
  return { content: [{ type: "text" as const, text: body }] };
}

const errorText = (body: string) => ({ ...text(body), isError: true });

function timeLeft(endTime: number | null): string {
  if (endTime === null) return "unknown";

  const seconds = Math.max(0, Math.round((endTime - Date.now()) / 1000));

  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Agents get ids like public:uuid, carrying the branch means no lookup is needed to find the session's DO */
const toAgentSessionId = (branch: SessionType, sessionId: string) => `${branch}:${sessionId}`;

function parseSessionId(id: string): { branch: SessionType; sessionId: string } | null {
  const sep = id.indexOf(":");
  if (sep === -1) return null;

  const branch = id.slice(0, sep) as SessionType;
  if (!VALID_SESSION_TYPES.includes(branch)) return null;

  return { branch, sessionId: id.slice(sep + 1) };
}

function describeBuild(branch: SessionType, build: string, builds: BranchBuilds): string {
  const twins = VALID_SESSION_TYPES.filter((other) => other !== branch && builds[other] === build);

  return twins.length > 0 ? `${build} (same build as ${twins.join(", ")})` : build;
}

export function createGluaServer(env: McpEnv, key: KeyContext, requestContext: RequestContext): McpServer {
  const server = new McpServer({ name: "glua.dev", version: "1.1.0" }, { instructions: instructionsFor(key) });

  const sessionFor = (id: string) => {
    const parsed = parseSessionId(id);

    return parsed
      ? { stub: sessionStub(env, parsed.branch, parsed.sessionId), logUrl: sessionUrl(parsed.sessionId) }
      : null;
  };

  /** Build info is a nice extra, failing to read it must never fail the tool call */
  const readBuilds = async (): Promise<BranchBuilds> => {
    try {
      return await managerStub(env).branchBuilds();
    } catch (e) {
      console.error("[mcp] failed to read branch builds:", e);
      return {};
    }
  };

  server.registerTool(
    "list_branches",
    {
      description:
        "List the GMod branches you can start a session on and the Steam build each one last ran. Branches on the same build behave the same, so testing one of them is enough.",
    },
    async () => {
      const builds = await readBuilds();

      const lines = VALID_SESSION_TYPES.map((branch) => {
        const build = builds[branch];
        const suffix = build ? ` [build ${describeBuild(branch, build, builds)}]` : "";

        return `- ${branch}: ${BRANCH_DESCRIPTIONS[branch]}${suffix}`;
      });

      return text(`Available branches:\n${lines.join("\n")}\n\nMost code should be tested on "public".`);
    },
  );

  server.registerTool(
    "start_session",
    {
      description:
        `Boot a real GMod server and get a session id for run_code, plus a log link you can share with the user. Waits up to ${AGENT_SESSION_TIMING.startSessionWait / 1000}s; if the server is still booting it returns the session id anyway, poll session_status until ACTIVE. ` +
        `Sessions last ${SESSION_MINUTES} minutes and close after ${IDLE_SECONDS} seconds without a run_code call, so start one right before you need it and end it when you're done. ` +
        `This key can have ${key.limits.concurrentSessions} open at a time.`,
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
          const open = grant.open.map((s) => `- ${toAgentSessionId(s.type, s.sessionId)}`).join("\n");

          return errorText(
            `This key can only have ${key.limits.concurrentSessions} session(s) open at a time on the ${key.plan} plan. Call end_session on one of these first, or wait for it to expire:\n${open}`,
          );
        }

        return errorText("All agent capacity is in use right now. Retry in a minute or two.");
      }

      const agentSessionId = toAgentSessionId(branch, grant.sessionId);
      const logUrl = sessionUrl(grant.sessionId);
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

          if (status.state === "CLOSED") {
            await refundDailySession(env, key.keyId);

            return errorText(
              `The server failed to boot (this is a glua.dev problem, not yours). It was not counted against your daily limit, try start_session again.\nlog: ${logUrl}`,
            );
          }

          if (status.ready) {
            const build = status.gameVersion
              ? describeBuild(branch, status.gameVersion, await readBuilds())
              : "unknown";

            return text(
              `Session ready.\nsession_id: ${agentSessionId}\nbranch: ${branch}\nbuild: ${build}\nlog: ${logUrl}\n` +
                `time left: ${timeLeft(status.endTime)}, or ${IDLE_SECONDS}s without a run_code call\n` +
                `Run Lua with run_code and call end_session when you're done so the slot frees up.`,
            );
          }
        }

        return text(
          `The server is still booting.\nsession_id: ${agentSessionId}\nbranch: ${branch}\nlog: ${logUrl}\n` +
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
      description:
        "Check whether a booting session is ready, or how much time an active one has left. Use after start_session returns a still-booting session.",
      inputSchema: {
        session_id: z.string().describe("A session id from start_session"),
      },
    },
    async ({ session_id }) => {
      const session = sessionFor(session_id);
      if (!session) return errorText(UNKNOWN_SESSION_ID);

      const status = await session.stub.mcpStatus(key.keyId);
      if (!status.ok) {
        return errorText("No session with that id for this key. Start a new one.");
      }

      if (status.state === "CLOSED") {
        return text(`CLOSED. Start a new session to run more code.\nlog: ${session.logUrl}`);
      }

      if (status.ready) {
        return text(`ACTIVE, ${timeLeft(status.endTime)} left. Run Lua with run_code.\nlog: ${session.logUrl}`);
      }

      return text("Still booting. Check again in a few seconds.");
    },
  );

  server.registerTool(
    "run_code",
    {
      description:
        "Run Lua server-side in an active session and get the console output it produced. Use print() to inspect values. " +
        `It returns once the console has been quiet for ${QUIET_SECONDS}s, so output from timers and hooks that fire later is not in the response: get it with read_console.`,
      inputSchema: {
        session_id: z.string().describe("A session id from start_session"),
        code: z.string().describe("Lua source to execute in the server realm"),
        name: z
          .string()
          .optional()
          .describe("Optional script name, shown on the session's log page and in Lua error traces"),
      },
    },
    async ({ session_id, code, name }) => {
      const session = sessionFor(session_id);
      if (!session) return errorText(UNKNOWN_SESSION_ID);

      const result = await session.stub.mcpRun(key.keyId, code, name);
      if (!result.ok) {
        return errorText(result.error);
      }

      const output = result.output.trim() ? result.output : "(no console output)";
      const note = OUTCOME_NOTES[result.outcome];

      return text(note ? `${output}\n\n${note}` : output);
    },
  );

  server.registerTool(
    "read_console",
    {
      description:
        "Read the end of a session's console log: everything the server printed once it was ready, including output that arrived after a run_code call returned. Works on a closed session too. To show the log to the user, give them the session's log link instead.",
      inputSchema: {
        session_id: z.string().describe("A session id from start_session"),
        tail: z.number().int().min(1).max(1000).default(100).describe("How many lines to return, counted from the end"),
        include_boot: z
          .boolean()
          .default(false)
          .describe("Include the server's startup output, only useful for debugging a boot problem"),
      },
    },
    async ({ session_id, tail, include_boot }) => {
      const session = sessionFor(session_id);
      if (!session) return errorText(UNKNOWN_SESSION_ID);

      const result = await session.stub.mcpLogs(key.keyId, tail, include_boot);
      if (!result.ok) {
        return errorText(result.error);
      }

      const output = result.output.trim() ? result.output : "(nothing printed yet)";
      const notes: string[] = [];
      if (result.bootLinesHidden > 0) notes.push(`[${result.bootLinesHidden} startup lines hidden]`);
      if (result.omitted > 0) notes.push(`[${result.omitted} earlier lines not shown, raise tail to see them]`);

      return text([...notes, output].join("\n"));
    },
  );

  server.registerTool(
    "end_session",
    {
      description:
        "Close a session and free its server slot. Always call this when you're done testing. Returns the link to the session's log page, which stays up afterwards.",
      inputSchema: {
        session_id: z.string().describe("A session id from start_session"),
      },
    },
    async ({ session_id }) => {
      const session = sessionFor(session_id);
      if (!session) return errorText(UNKNOWN_SESSION_ID);

      const result = await session.stub.mcpClose(key.keyId);
      if (!result.ok) {
        return errorText(result.error);
      }

      return text(`Session closed.\nlog: ${session.logUrl}`);
    },
  );

  return server;
}
