import { Container } from "@cloudflare/containers";
import type {
  AgentMessage,
  ClientMessage,
  ScriptEntry,
  ServerMessage,
  SessionMetadata,
  SessionType,
} from "@glua/shared";
import { AGENT_SESSION_TIMING, MAX_SCRIPT_SIZE, MAX_SCRIPTS_PER_SESSION } from "@glua/shared";
import {
  AGENT_TOKEN_HEADER,
  MAX_START_RETRIES,
  SESSION_PROFILES,
  SESSION_TIMING,
  type SessionProfile,
} from "../constants";
import type { Env } from "../env";
import {
  type CapacitySnapshot,
  type CloseReason,
  notify,
  OBS_CONTEXT_HEADER,
  parseContext,
  type RequestContext,
} from "../observability";
import type { SessionOrigin } from "../queue/types";
import { managerStub, readSessionLogs } from "../utils";
import { BOOT_LINE_COUNT, CLOSED_FLAG, MCP_KEY_ID } from "./storage-keys";
import type { McpResult, McpStatus, RunOutcome, SessionState } from "./types";

// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape byte is the thing being stripped
const stripAnsi = (line: string) => line.replace(/\u001b\[[0-9;]*m/g, "");
/** Printed by docker/harness.lua right before it runs a script */
const SCRIPT_START_MARKER = "[GLuaDev] INFO: Executing: ";
/** Part of the error @cloudflare/containers throws when it gives up on getting an instance */
const NO_INSTANCE_ERROR = "no container instance";
const MAX_SCRIPT_NAME_LENGTH = 64;
const LSP_MAX_MESSAGE_BYTES = 1 << 20;
const lspEncoder = new TextEncoder();

/**
 * Manages a single GMod container session
 *
 * Lifecycle: NEW → PROVISIONING → ACTIVE → CLOSED
 *
 * Each session gets its own Durable Object (keyed by UUID via idFromName)
 * The DO owns the container, relays messages between browser(s) and the container's agent process, and flushes logs/scripts to R2 periodically
 *
 * Subclasses only override `branch` to select which GMod build to run
 */
export class BaseSession extends Container<Env> {
  protected branch: SessionType = "public";

  private sessionState: SessionState;
  private browserSockets: Set<WebSocket>;
  private containerSocket: WebSocket | null;
  private lspAgentSocket: WebSocket | null;
  private lspBrowserSocket: WebSocket | null;
  private logBuffer: string[];
  private logLineCount: number;
  private scriptBuffer: Record<string, ScriptEntry>;
  private scriptCount: number;
  private sessionMetadata: SessionMetadata | null;
  private sessionEndTime?: number;
  private sessionDuration?: number;
  private extensionGranted = false;
  private startRetries = 0;
  private provisioningStartedAt?: number;
  // Per-session secret minted when we start the container and handed to it via envVars
  // The agent echoes it on the /ws/agent handshake so a browser that knows the session UUID still can't impersonate the container
  private agentToken?: string;
  private lastExitCode?: number;
  private lastExitReason?: string;
  // Set when the session was opened through the MCP worker, which selects the agent profile below
  private mcpKeyId?: string;
  private lastActivity = 0;
  private serverReady = false;
  // How many log lines came before the server was ready, unset if it never got there
  private bootLineCount?: number;
  // Live run_code calls park an array here, LOG lines are appended to each until the call removes it
  private activeCaptures = new Set<string[]>();

  // Best-effort geo context, lost on DO eviction, which is fine
  // Worst case the end-session embed is missing location info
  protected obsContext?: RequestContext;

  constructor(ctx: Container<Env>["ctx"], env: Env) {
    super(ctx, env, {
      sleepAfter: "5m",
      defaultPort: 8080,
    });

    this.sessionState = "NEW";
    this.browserSockets = new Set();
    this.containerSocket = null;
    this.lspAgentSocket = null;
    this.lspBrowserSocket = null;
    this.logBuffer = [];
    this.logLineCount = 0;
    this.scriptBuffer = {};
    this.scriptCount = 0;
    this.sessionMetadata = null;

    ctx.blockConcurrencyWhile(async () => {
      const stored = await ctx.storage.get<boolean | string | number>([CLOSED_FLAG, MCP_KEY_ID, BOOT_LINE_COUNT]);
      if (stored.get(CLOSED_FLAG)) this.sessionState = "CLOSED";

      this.mcpKeyId = stored.get(MCP_KEY_ID) as string | undefined;
      this.bootLineCount = stored.get(BOOT_LINE_COUNT) as number | undefined;
      this.lastActivity = Date.now();
    });
  }

  // ── Fetch entrypoint ──

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/internal/broadcast") {
      return this.handleInternalBroadcast(request);
    }

    if (this.sessionState === "CLOSED") {
      return new Response("This session has been closed.", { status: 410 });
    }

    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected a WebSocket upgrade request.", { status: 426 });
    }

    const sessionId = url.searchParams.get("session");
    if (!sessionId) {
      return new Response("WebSocket request missing session ID.", { status: 400 });
    }

    if ((url.pathname === "/ws/agent" || url.pathname === "/ws/lsp-agent") && !this.isValidAgentToken(request)) {
      return new Response("Forbidden", { status: 403 });
    }

    if (url.pathname === "/ws/browser" && this.sessionState === "NEW") {
      if (!(await this.verifyAllocation(sessionId))) {
        return new Response("Session not found.", { status: 404 });
      }

      const startedByAnotherTab = this.sessionState !== "NEW";
      if (!startedByAnotherTab) {
        this.beginProvisioning(sessionId, parseContext(request.headers.get(OBS_CONTEXT_HEADER)));
      }
    }

    if (url.pathname === "/ws/lsp-agent" && this.lspAgentSocket) {
      this.closeLspSockets(1012, "LSP agent reconnected.");
    }

    if (url.pathname === "/ws/lsp") {
      if (this.lspBrowserSocket) return new Response("LSP is in use by another tab.", { status: 409 });
      if (this.lspAgentSocket?.readyState !== WebSocket.OPEN) {
        return new Response("LSP agent not connected.", { status: 503 });
      }
    }

    const [client, server] = Object.values(new WebSocketPair());

    if (url.pathname === "/ws/agent") {
      this.handleAgentConnection(server);
    } else if (url.pathname === "/ws/lsp-agent") {
      this.handleLspAgentConnection(server);
    } else if (url.pathname === "/ws/browser") {
      this.handleBrowserWebSocket(server, sessionId);
    } else if (url.pathname === "/ws/lsp") {
      this.handleLspBrowserSocket(server);
    } else {
      return new Response("Unknown WebSocket endpoint.", { status: 404 });
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  private async verifyAllocation(sessionId: string): Promise<boolean> {
    try {
      return await managerStub(this.env).verifyAllocation(sessionId, this.branch);
    } catch (e) {
      console.error("verifyAllocation RPC failed:", e);

      return false;
    }
  }

  private beginProvisioning(sessionId: string, context: RequestContext | undefined): void {
    this.sessionState = "PROVISIONING";
    this.provisioningStartedAt = Date.now();
    this.schedule(SESSION_TIMING.provisioningBudget / 1000, "checkProvisioning").catch((e) =>
      console.error("Failed to schedule checkProvisioning:", e),
    );
    this.obsContext = context;
    this.systemLog("\u001b[33mProvisioning container... Waiting for agent connection.\u001b[0m");

    void (async () => {
      const capacity = await this.fetchCapacitySnapshot();
      await notify.sessionStarted(this.env, {
        sessionId,
        branch: this.branch,
        origin: this.origin,
        context: this.obsContext ?? { ip: "unknown" },
        capacity,
      });
    })();

    void this.startContainer(sessionId);
  }

  // ── MCP session RPC ──
  //
  // Called over typed DO stubs from the MCP worker, there is no HTTP surface to these
  // Every call carries the API key id that opened the session, a mismatch is refused

  async mcpStart(keyId: string, context: RequestContext | undefined): Promise<McpResult<{ state: SessionState }>> {
    if (this.sessionState === "CLOSED") {
      return { ok: false, error: "Session already closed" };
    }

    if (this.sessionState === "NEW") {
      if (!(await this.verifyAllocation(this.sessionId))) {
        return { ok: false, error: "Session was not allocated" };
      }

      this.mcpKeyId = keyId;
      this.lastActivity = Date.now();
      await this.ctx.storage.put(MCP_KEY_ID, keyId);
      this.beginProvisioning(this.sessionId, context);
    } else if (keyId !== this.mcpKeyId) {
      return { ok: false, error: "Key does not own this session" };
    }

    return { ok: true, state: this.sessionState };
  }

  async mcpStatus(keyId: string): Promise<McpResult<McpStatus>> {
    return (
      this.mcpDenied(keyId) ?? {
        ok: true,
        state: this.sessionState,
        ready: this.serverReady,
        endTime: this.sessionEndTime ?? null,
        gameVersion: this.sessionMetadata?.gameVersion ?? null,
      }
    );
  }

  async mcpRun(
    keyId: string,
    code: string,
    name?: string,
  ): Promise<McpResult<{ output: string; outcome: RunOutcome }>> {
    const denied = this.mcpDenied(keyId);
    if (denied) return denied;

    if (code.length === 0) {
      return { ok: false, error: "Missing code" };
    }

    if (this.sessionState === "CLOSED") {
      return {
        ok: false,
        error: "This session has closed. read_console still has its log, start a new one to run code",
      };
    }

    if (!this.serverReady || this.containerSocket?.readyState !== WebSocket.OPEN) {
      return { ok: false, error: "The server is still booting, poll session_status until it reports ACTIVE" };
    }

    const recorded = this.recordScript(name, code);
    if (!recorded.ok) {
      return { ok: false, error: recorded.error };
    }

    this.lastActivity = Date.now();

    const captured: string[] = [];
    this.activeCaptures.add(captured);

    try {
      this.containerSocket.send(JSON.stringify({ type: "SCRIPT", payload: { name: recorded.name, content: code } }));
      const outcome = await this.collectUntilQuiet(captured);

      const lines = captured.map(stripAnsi);
      const startLine = lines.findIndex((line) => line.includes(SCRIPT_START_MARKER));

      return { ok: true, output: lines.slice(startLine + 1).join("\n"), outcome };
    } finally {
      this.activeCaptures.delete(captured);
    }
  }

  /** The console as a whole rather than one run_code slice, readable after the session has closed too */
  async mcpLogs(
    keyId: string,
    tail: number,
    includeBoot: boolean,
  ): Promise<McpResult<{ output: string; omitted: number; bootLinesHidden: number }>> {
    const denied = this.mcpDenied(keyId);
    if (denied) return denied;

    const flushed = await readSessionLogs(this.env.LOG_BUCKET, this.sessionId);
    const allLines = this.withBufferedLogs(flushed).split("\n").map(stripAnsi);
    if (allLines.at(-1) === "") allLines.pop();

    const bootLinesHidden = includeBoot ? 0 : (this.bootLineCount ?? 0);
    const lines = allLines.slice(bootLinesHidden);

    return {
      ok: true,
      output: lines.slice(-tail).join("\n"),
      omitted: Math.max(0, lines.length - tail),
      bootLinesHidden,
    };
  }

  async mcpClose(keyId: string): Promise<McpResult> {
    const denied = this.mcpDenied(keyId);
    if (denied) return denied;

    if (this.sessionState !== "CLOSED") await this.closeSession("clean");

    return { ok: true };
  }

  private mcpDenied(keyId: string): { ok: false; error: string } | null {
    if (this.mcpKeyId === undefined || keyId !== this.mcpKeyId) {
      return { ok: false, error: "No session with that id for this key. It may have expired, start a new one." };
    }

    return null;
  }

  /** Waits for the script to start and then for the console to stay quiet for runQuietMs, giving up after runMaxMs */
  private async collectUntilQuiet(captured: string[]): Promise<RunOutcome> {
    const startedAt = Date.now();
    let started = false;
    let lastCount = 0;
    let lastChangeAt = startedAt;

    while (this.sessionState === "ACTIVE") {
      await scheduler.wait(200);

      const now = Date.now();
      started ||= captured.some((line) => stripAnsi(line).includes(SCRIPT_START_MARKER));

      if (captured.length !== lastCount) {
        lastCount = captured.length;
        lastChangeAt = now;
      }

      if (started && now - lastChangeAt >= AGENT_SESSION_TIMING.runQuietMs) return "done";
      if (now - startedAt >= AGENT_SESSION_TIMING.runMaxMs) return started ? "still_printing" : "not_started";
    }

    return "session_closed";
  }

  private markServerReady(): void {
    if (this.serverReady || this.sessionState !== "ACTIVE") return;

    this.serverReady = true;
    this.bootLineCount = this.logLineCount;
    this.ctx.storage
      .put(BOOT_LINE_COUNT, this.bootLineCount)
      .catch((e) => console.error("Failed to store the boot line count:", e));

    if (this.origin !== "mcp") return;

    // Agent sessions are too short to spend on boot time, the pending expiry check re-arms itself for the new deadline
    this.lastActivity = Date.now();
    this.sessionEndTime = Date.now() + this.profile.duration;
    this.broadcast({ type: "SESSION_TIMER", payload: this.timerPayload() });
  }

  // ── Agent (container) connection ──

  private handleAgentConnection(ws: WebSocket) {
    ws.accept();

    if (this.sessionState === "CLOSED") {
      ws.close(1000, "Session closed.");
      return;
    }

    if (this.containerSocket || this.sessionState !== "PROVISIONING") {
      const warnMsg = `Agent connection in unexpected state: ${this.sessionState}, containerSocket=${!!this.containerSocket}`;
      console.warn(warnMsg);
      this.notifyAsync(
        notify.error(this.env, {
          where: "handleAgentConnection: unexpected state",
          error: new Error(warnMsg),
          sessionId: this.ctx.id.name,
          branch: this.branch,
          context: this.obsContext,
        }),
      );
    }

    this.containerSocket = ws;
    this.sessionState = "ACTIVE";

    this.sessionDuration = this.profile.duration;
    this.sessionEndTime = Date.now() + this.sessionDuration;
    this.broadcast({ type: "SESSION_TIMER", payload: this.timerPayload() });
    this.systemLog("\u001b[32mAgent connected. Session is live.\u001b[0m");

    this.renewActivityTimeout();
    this.scheduleTick();
    this.scheduleExpiryCheck(this.sessionEndTime);

    ws.addEventListener("message", this.onAgentMessage);
    ws.addEventListener("close", () => this.closeSession("agent_ws_close"));
    ws.addEventListener("error", () => this.closeSession("agent_ws_error"));
  }

  // ── Browser connection ──

  private handleBrowserWebSocket(ws: WebSocket, sessionId: string) {
    ws.accept();

    ws.addEventListener("message", (msg) => this.onBrowserMessage(msg));
    ws.addEventListener("close", () => this.browserSockets.delete(ws));

    // Sends the history replay, then subscribes the socket to live output
    // Subscribing happens after the replay snapshot (same synchronous step) so every line is partitioned: replayed if it predates the subscribe, broadcast live if it follows, never both
    void this.restoreHistory(ws, sessionId);
  }

  private async handleInternalBroadcast(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const body = await request.json<{ message?: string }>().catch(() => ({}) as { message?: string });
    if (typeof body.message !== "string" || body.message.length === 0) {
      return new Response("Missing message", { status: 400 });
    }

    this.broadcast({ type: "SYSTEM_NOTICE", payload: { message: body.message } });
    return new Response("ok");
  }

  /** Appends the lines not yet flushed to R2, must stay synchronous: restoreHistory relies on it for its snapshot boundary */
  private withBufferedLogs(flushed: string): string {
    if (this.logBuffer.length === 0) return flushed;

    const separator = flushed.length > 0 && !flushed.endsWith("\n") ? "\n" : "";

    return flushed + separator + this.logBuffer.join("\n");
  }

  private async restoreHistory(ws: WebSocket, sessionId: string) {
    let flushed = "";
    try {
      flushed = await readSessionLogs(this.env.LOG_BUCKET, sessionId);
    } catch (e) {
      // R2 unavailable: still replay the in-memory tail below and subscribe, rather than dropping the socket entirely
      console.error("Could not restore log history from R2:", e);
    }

    // No await from here until browserSockets.add: the logBuffer snapshot and the subscribe must agree on a single boundary
    // A LOG that arrives before this block lands in the snapshot (replayed, not yet subscribed); one that arrives after is broadcast live (subscribed, not in the snapshot)
    const history = this.withBufferedLogs(flushed);

    if (this.sessionState === "CLOSED") {
      // Session closed while we were reading: deliver the replay, then close the socket like closeSession would have
      if (history.length > 0) this.send(ws, { type: "HISTORY", payload: history });
      this.send(ws, { type: "SESSION_CLOSED" });
      try {
        ws.close(1000, "Session ended.");
      } catch {
        /* already closed */
      }
      return;
    }

    if (history.length > 0) this.send(ws, { type: "HISTORY", payload: history });
    this.browserSockets.add(ws);

    if (this.sessionMetadata) {
      this.send(ws, { type: "CONTEXT_UPDATE", payload: this.sessionMetadata });
    }

    // We weren't subscribed during the R2 read, so a PROVISIONING→ACTIVE transition may have broadcast a timer this socket missed
    if (this.sessionState === "ACTIVE" && this.sessionEndTime) {
      this.send(ws, { type: "SESSION_TIMER", payload: this.timerPayload() });
    }

    // Scripts land in a separate client store with no ordering tie to logs, so this can await freely after the subscribe
    void this.restoreScripts(ws, sessionId);
  }

  private async restoreScripts(ws: WebSocket, sessionId: string) {
    try {
      const sessionKey = `sessions/${sessionId}/session.json`;
      const existingSession = await this.env.LOG_BUCKET.get(sessionKey);
      let allScripts: Record<string, ScriptEntry> = {};
      if (existingSession) {
        const sessionData = JSON.parse(await existingSession.text());
        allScripts = sessionData.scripts || {};
      }
      Object.assign(allScripts, this.scriptBuffer);
      if (Object.keys(allScripts).length > 0) {
        this.send(ws, { type: "SCRIPT_HISTORY", payload: allScripts });
      }
    } catch (e) {
      console.error("Could not restore script history from R2:", e);
    }
  }

  // ── LSP relay ──

  private handleLspAgentConnection(ws: WebSocket): void {
    this.lspAgentSocket = ws;
    this.acceptLspSocket(ws, true);
  }

  private handleLspBrowserSocket(ws: WebSocket): void {
    this.lspBrowserSocket = ws;
    this.acceptLspSocket(ws, false);
  }

  private acceptLspSocket(ws: WebSocket, fromAgent: boolean): void {
    ws.accept();

    const isCurrent = () => ws === (fromAgent ? this.lspAgentSocket : this.lspBrowserSocket);

    ws.addEventListener("message", (event) => {
      if (!isCurrent()) return;

      const peer = fromAgent ? this.lspBrowserSocket : this.lspAgentSocket;
      if (peer) this.forwardLspMessage(peer, event.data);
    });

    ws.addEventListener("close", () => {
      if (isCurrent()) this.closeLspSockets(1000, "LSP peer disconnected.");
    });

    ws.addEventListener("error", () => {
      if (isCurrent()) this.closeLspSockets(1011, "LSP socket error.");
    });
  }

  private forwardLspMessage(peer: WebSocket, data: unknown): void {
    if (typeof data !== "string") {
      this.closeLspSockets(1003, "Expected an LSP text message.");
      return;
    }

    if (data.length > LSP_MAX_MESSAGE_BYTES || lspEncoder.encode(data).byteLength > LSP_MAX_MESSAGE_BYTES) {
      this.closeLspSockets(1009, "LSP message too large.");
      return;
    }

    try {
      peer.send(data);
    } catch (error) {
      console.error("Failed to relay LSP message:", error);
      this.closeLspSockets(1011, "LSP relay failed.");
    }
  }

  private closeLspSockets(code: number, reason: string): void {
    const sockets = [this.lspBrowserSocket, this.lspAgentSocket];
    this.lspBrowserSocket = null;
    this.lspAgentSocket = null;

    for (const socket of sockets) {
      try {
        socket?.close(code, reason);
      } catch (error) {
        console.debug("Failed to close LSP socket:", error);
      }
    }
  }

  // ── Container lifecycle ──

  private async startContainer(sessionId: string) {
    if (this.sessionState !== "PROVISIONING") return;
    // a start that reported failure can still come up later, so every attempt shares one token
    this.agentToken ??= crypto.randomUUID();

    try {
      await this.start({
        envVars: {
          SESSION_ID: sessionId,
          WORKER_URL: "https://glua.dev",
          AGENT_TOKEN: this.agentToken,
        },
      });

      this.systemLog("\u001b[33mContainer started. Waiting for agent...\u001b[0m");
    } catch (e) {
      console.error("Container start error:", e);
      const message = e instanceof Error ? e.message : String(e);

      if (message.includes(NO_INSTANCE_ERROR)) {
        await this.retryAfterNoInstance(sessionId);
        return;
      }

      this.systemLog(`\u001b[31mFailed to start container: ${message}\u001b[0m`);
      this.notifyAsync(
        notify.error(this.env, {
          where: "startContainer",
          error: e,
          sessionId,
          branch: this.branch,
          context: this.obsContext,
        }),
      );
      await this.closeSession("container_start_failed");
    }
  }

  /** Keeps trying until an instance frees up or checkProvisioning closes the session */
  private async retryAfterNoInstance(sessionId: string): Promise<void> {
    const delay = SESSION_TIMING.noInstanceRetryDelay;
    this.systemLog(`\u001b[33mNo free container yet, trying again in ${delay / 1000}s...\u001b[0m`);

    await scheduler.wait(delay);
    void this.startContainer(sessionId);
  }

  override async onStop(params: { exitCode: number; reason: "exit" | "runtime_signal" }): Promise<void> {
    this.lastExitCode = params.exitCode;
    this.lastExitReason = params.reason;

    if (this.sessionState !== "PROVISIONING") {
      await this.closeSession("container_stopped");
      return;
    }

    const attempt = this.startRetries + 1;
    console.warn(
      `[onStop] Container died during provisioning on attempt ${attempt} (exit ${params.exitCode}, ${params.reason})`,
    );
    this.systemLog(
      `\u001b[31mContainer exited during startup on attempt ${attempt} (exit code ${params.exitCode}, ${params.reason}).\u001b[0m`,
    );

    const elapsed = this.provisioningStartedAt === undefined ? 0 : Date.now() - this.provisioningStartedAt;
    const budgetSpent = elapsed >= SESSION_TIMING.provisioningBudget;

    if (this.startRetries >= MAX_START_RETRIES || budgetSpent) {
      this.systemLog(
        `\u001b[31mGave up after ${attempt} attempt(s) over ${Math.round(elapsed / 1000)}s. The game server never finished booting. This is a glua.dev problem, not your script.\u001b[0m`,
      );
      await this.closeSession("container_start_failed");
      return;
    }

    this.startRetries++;
    this.systemLog(`\u001b[33mRetrying (${this.startRetries}/${MAX_START_RETRIES})...\u001b[0m`);
    // failing sessions never reach an activityTick flush, so persist now
    await this.flushLogsToR2();

    await scheduler.wait(2000);
    void this.startContainer(this.sessionId);
  }

  override async onError(error: unknown): Promise<void> {
    console.error("Container error:", error);

    const message = error instanceof Error ? error.message : String(error);
    const isDeployRollout = /new version rollout/i.test(message);

    if (isDeployRollout) {
      this.broadcast({
        type: "SYSTEM_NOTICE",
        payload: {
          message:
            "We just pushed an update to glua.dev. We can't hot-swap running sessions (yet), so yours had to be closed. Sorry about that 🥀 Start a new one to pick up where you left off!",
        },
      });

      await this.closeSession("deploy_rollout");
      return;
    }

    this.notifyAsync(
      notify.error(this.env, {
        where: "Container.onError",
        error,
        sessionId: this.ctx.id.name,
        branch: this.branch,
        context: this.obsContext,
      }),
    );
    await this.closeSession("container_error");
  }

  // ── Message handlers ──

  private onAgentMessage = (msg: MessageEvent) => {
    try {
      const message = JSON.parse(msg.data as string) as AgentMessage;
      switch (message.type) {
        case "LOG": {
          const lines = Array.isArray(message.payload) ? message.payload : [String(message.payload)];
          this.logBuffer.push(...lines);
          this.logLineCount += lines.length;
          for (const capture of this.activeCaptures) capture.push(...lines);
          this.broadcast({ type: "LOGS", payload: lines });
          break;
        }
        case "HEALTH":
          this.broadcast({ type: "HEALTH", payload: message.payload });
          break;
        case "METADATA": {
          const p = message.payload;
          if (typeof p.branch === "string" && typeof p.gameVersion === "string" && typeof p.containerTag === "string") {
            this.sessionMetadata = {
              branch: p.branch,
              gameVersion: p.gameVersion,
              containerTag: p.containerTag,
              lspWorkspacePath: typeof p.lspWorkspacePath === "string" ? p.lspWorkspacePath : undefined,
              startedAt: Date.now(),
            };

            this.broadcast({ type: "CONTEXT_UPDATE", payload: this.sessionMetadata });
            this.notifyAsync(this.reportBuild(p.gameVersion));
          }

          if (!p.sendsReady) this.markServerReady();
          break;
        }
        case "READY":
          this.markServerReady();
          break;
        case "AGENT_SHUTDOWN":
          this.broadcast({ type: "LOGS", payload: ["\u001b[31mAgent is shutting down...\u001b[0m"] });
          void this.closeSession("agent_shutdown");
          break;
        default:
          console.warn(`Unknown agent message type: ${(message as { type: string }).type}`);
      }
    } catch (e) {
      console.error("Failed to parse agent message:", e);
    }
  };

  private onBrowserMessage(msg: MessageEvent) {
    try {
      const message = JSON.parse(msg.data as string) as ClientMessage;

      if (message.type === "REQUEST_EXTENSION") {
        this.handleExtensionRequest();
        return;
      }

      if (message.type === "CLOSE_SESSION") {
        if (this.sessionState === "ACTIVE") {
          void this.closeSession("clean");
        }
        return;
      }

      if (this.containerSocket?.readyState !== WebSocket.OPEN) return;

      if (message.type === "SCRIPT") {
        const recorded = this.recordScript(message.payload.name, message.payload.content ?? "");
        if (!recorded.ok) {
          this.broadcast({ type: "LOGS", payload: [`\u001b[31m${recorded.error}.\u001b[0m`] });
          return;
        }

        message.payload.name = recorded.name;
      }

      this.containerSocket.send(JSON.stringify(message));
    } catch (e) {
      console.error("Failed to parse browser message:", e);
    }
  }

  /** Script-count and size bookkeeping shared by the browser SCRIPT path and MCP run_code */
  private recordScript(
    name: string | undefined,
    content: string,
  ): { ok: true; name: string } | { ok: false; error: string } {
    if (content.length > MAX_SCRIPT_SIZE) {
      return { ok: false, error: "Script too large (max 64KB)" };
    }

    if (this.scriptCount >= MAX_SCRIPTS_PER_SESSION) {
      return { ok: false, error: `Script limit reached (max ${MAX_SCRIPTS_PER_SESSION} per session)` };
    }

    this.scriptCount++;
    const cleanName = (name ?? "")
      .replace(/\.lua$/i, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .slice(0, MAX_SCRIPT_NAME_LENGTH);
    const resolvedName = `${cleanName || "script"}_${this.scriptCount}.lua`;
    this.scriptBuffer[resolvedName] = { content, logLine: this.logLineCount };
    this.broadcast({
      type: "SCRIPT_EXECUTED",
      payload: { name: resolvedName, content, logLine: this.logLineCount },
    });

    return { ok: true, name: resolvedName };
  }

  // ── Session timer ──

  private timerPayload() {
    if (this.sessionEndTime === undefined || this.sessionDuration === undefined) {
      throw new Error("timerPayload called before session became active");
    }

    return {
      endTime: this.sessionEndTime,
      duration: this.sessionDuration,
      extensionThreshold: SESSION_TIMING.extensionThreshold,
    };
  }

  private handleExtensionRequest() {
    if (!this.sessionEndTime || !this.sessionDuration || this.sessionState !== "ACTIVE") return;
    if (this.extensionGranted || !this.profile.extensions) return;

    const remaining = this.sessionEndTime - Date.now();
    if (remaining > SESSION_TIMING.extensionThreshold) return;

    this.extensionGranted = true;

    const elapsed = Date.now() - (this.sessionEndTime - this.sessionDuration);
    const newDuration = Math.min(elapsed + remaining + SESSION_TIMING.extension, SESSION_TIMING.hardLimit);
    const newEndTime = Date.now() + (newDuration - elapsed);

    this.sessionDuration = newDuration;
    this.sessionEndTime = newEndTime;
    this.broadcast({ type: "SESSION_TIMER", payload: this.timerPayload() });
    // The pending checkSessionExpiry fires at the old deadline, sees time remaining, and re-arms for the new one
  }

  // ── Session shutdown ──

  async closeSession(reason: CloseReason) {
    if (this.sessionState === "CLOSED") return;
    this.sessionState = "CLOSED";
    await this.ctx.storage.put(CLOSED_FLAG, true);
    const endedAt = Date.now();

    this.systemLog(`\u001b[2mSession ended (${reason}).\u001b[0m`);

    // never-ACTIVE sessions still need session.json; after a DO eviction the in-memory copy is gone
    if (!this.sessionMetadata) {
      try {
        const existing = await this.env.LOG_BUCKET.get(`sessions/${this.sessionId}/session.json`);
        if (existing) {
          this.sessionMetadata = (JSON.parse(await existing.text()) as { metadata?: SessionMetadata }).metadata ?? null;
        }
      } catch {
        /* fall through to the synthesized record below */
      }
    }

    this.sessionMetadata ??= {
      branch: this.branch,
      gameVersion: "unknown",
      containerTag: "unknown",
      startedAt: this.provisioningStartedAt ?? endedAt,
    };

    this.sessionMetadata.endedAt = endedAt;
    this.sessionMetadata.closeReason = reason;

    if (this.containerSocket) {
      try {
        this.containerSocket.close(1000, "Session closed.");
      } catch {
        /* socket already closed */
      }
    }

    this.containerSocket = null;

    this.broadcast({ type: "SESSION_CLOSED" });
    this.browserSockets.forEach((ws) => {
      try {
        ws.close(1000, "Session ended.");
      } catch {
        /* socket already closed */
      }
    });

    this.closeLspSockets(1000, "Session closed.");

    await this.flushLogsToR2();
    await this.flushSessionToR2();

    try {
      await this.stop();
    } catch (e) {
      console.error("Error stopping container:", e);
    }

    await this.notifyQueueManagerOfClosure();

    this.notifyAsync(
      (async () => {
        const capacity = await this.fetchCapacitySnapshot();
        await notify.sessionEnded(this.env, {
          sessionId: this.ctx.id.name ?? "unknown",
          branch: this.branch,
          origin: this.origin,
          reason,
          startedAt: this.sessionMetadata?.startedAt,
          endedAt,
          scriptCount: this.scriptCount,
          logLineCount: this.logLineCount,
          extensionGranted: this.extensionGranted,
          exitCode: this.lastExitCode,
          exitReason: this.lastExitReason,
          startAttempts: this.startRetries + 1,
          context: this.obsContext,
          capacity,
        });
      })(),
    );
  }

  private async notifyQueueManagerOfClosure() {
    try {
      await managerStub(this.env).sessionClosed(this.sessionId);
    } catch (e) {
      console.error("Failed to notify queue manager:", e);
    }
  }

  // ── Scheduled callbacks (periodic flush + timeout check) ──
  //
  // These run through the Container class's schedule() API rather than a raw alarm() override
  // The Container class owns the DO's single alarm slot: it uses it to enforce sleepAfter, sync container exit events, and clean up after itself
  // Overriding alarm(), or colliding with its scheduleNextAlarm method, breaks all of that and leaves every session DO waking on a leaked alarm forever

  /**
   * Heartbeat while the session is live: flushes buffers to R2 and keeps the container's activity timeout renewed
   * Re-schedules itself until the session closes
   */
  async activityTick() {
    if (this.sessionState !== "ACTIVE") return;

    const idleLimit = this.profile.idleLimit;
    if (idleLimit !== null && this.serverReady && Date.now() - this.lastActivity > idleLimit) {
      await this.closeSession("idle_timeout");
      return;
    }

    try {
      await this.flushLogsToR2();
      await this.flushSessionToR2();
    } catch (e) {
      console.error("[activityTick] flush error:", e);
    }

    this.renewActivityTimeout();
    this.scheduleTick();
  }

  /**
   * Fires at the session deadline
   * Extensions move sessionEndTime after this is scheduled, so waking up early just means re-arming for the new deadline
   * Also reaps orphans: if the DO was restarted mid-session, sessionEndTime is gone and we close rather than let the container linger
   */
  async checkSessionExpiry() {
    if (this.sessionState === "CLOSED") return;

    // schedule() has one-second granularity, so this can fire up to ~1s before the deadline
    // Close rather than re-arm for a sub-second gap
    if (this.sessionEndTime === undefined || Date.now() >= this.sessionEndTime - 1000) {
      await this.closeSession("timer_expired");
      return;
    }

    this.scheduleExpiryCheck(this.sessionEndTime);
  }

  async checkProvisioning() {
    if (this.sessionState !== "PROVISIONING") return;
    this.systemLog(
      `\u001b[31mNo agent connected within ${SESSION_TIMING.provisioningBudget / 1000}s, giving up on this session.\u001b[0m`,
    );
    await this.closeSession("container_start_failed");
  }

  private scheduleTick(): void {
    this.schedule(SESSION_TIMING.activityPing / 1000, "activityTick").catch((e) =>
      console.error("Failed to schedule activityTick:", e),
    );
  }

  private scheduleExpiryCheck(endTime: number): void {
    this.schedule(new Date(endTime), "checkSessionExpiry").catch((e) =>
      console.error("Failed to schedule expiry check:", e),
    );
  }

  // ── R2 persistence ──

  private async flushLogsToR2() {
    if (this.logBuffer.length === 0) return;
    const lines = this.logBuffer;
    this.logBuffer = [];

    // Each flush writes its own chunk object because R2 can't append
    // Read-modify-writing one big log re-copied the whole thing every 30s and could drop lines when two flushes overlapped
    // Millisecond timestamps keep chunk keys in chronological sort order
    const chunkKey = `sessions/${this.sessionId}/logs/${Date.now()}.log`;

    try {
      await this.env.LOG_BUCKET.put(chunkKey, `${lines.join("\n")}\n`);
    } catch (e) {
      console.error(`Failed to flush logs for ${this.sessionId}:`, e);
      this.logBuffer.unshift(...lines);
      this.notifyAsync(
        notify.error(this.env, {
          where: "flushLogsToR2",
          error: e,
          sessionId: this.ctx.id.name,
          branch: this.branch,
          context: this.obsContext,
        }),
      );
    }
  }

  private async flushSessionToR2() {
    const hasNewScripts = Object.keys(this.scriptBuffer).length > 0;
    if (!hasNewScripts && !this.sessionMetadata) return;

    const sessionKey = `sessions/${this.sessionId}/session.json`;

    try {
      const existing = await this.env.LOG_BUCKET.get(sessionKey);
      let session: { metadata: SessionMetadata | null; scripts: Record<string, ScriptEntry> } = {
        metadata: null,
        scripts: {},
      };

      if (existing) {
        session = JSON.parse(await existing.text());
      }

      if (this.sessionMetadata) {
        session.metadata = this.sessionMetadata;
      }
      Object.assign(session.scripts, this.scriptBuffer);
      await this.env.LOG_BUCKET.put(sessionKey, JSON.stringify(session));
      this.scriptBuffer = {};
    } catch (e) {
      console.error(`Failed to flush session data for ${this.sessionId}:`, e);
      this.notifyAsync(
        notify.error(this.env, {
          where: "flushSessionToR2",
          error: e,
          sessionId: this.ctx.id.name,
          branch: this.branch,
          context: this.obsContext,
        }),
      );
    }
  }

  // ── Helpers ──

  private async fetchCapacitySnapshot(): Promise<CapacitySnapshot | undefined> {
    try {
      const res = await managerStub(this.env).fetch(
        `http://do/internal/capacity?branch=${encodeURIComponent(this.branch)}&origin=${this.origin}`,
      );
      if (!res.ok) return undefined;
      return await res.json<CapacitySnapshot>();
    } catch (e) {
      console.error("[obs] fetchCapacitySnapshot failed:", e);
      return undefined;
    }
  }

  private async reportBuild(build: string): Promise<void> {
    try {
      await managerStub(this.env).recordBuild(this.branch, build);
    } catch (e) {
      console.error("Failed to report the branch build:", e);
    }
  }

  private notifyAsync(promise: Promise<unknown>): void {
    this.ctx.waitUntil(promise);
  }

  // Constant-time comparison against the token we minted for this session's container
  // Rejects when no container has been started (token unset), e.g. a stray /ws/agent to a fresh or evicted DO
  private isValidAgentToken(request: Request): boolean {
    const presented = request.headers.get(AGENT_TOKEN_HEADER);
    if (!this.agentToken || !presented) return false;
    const a = new TextEncoder().encode(presented);
    const b = new TextEncoder().encode(this.agentToken);
    if (a.byteLength !== b.byteLength) return false;
    return crypto.subtle.timingSafeEqual(a, b);
  }

  private get origin(): SessionOrigin {
    return this.mcpKeyId ? "mcp" : "web";
  }

  private get profile(): SessionProfile {
    return SESSION_PROFILES[this.origin];
  }

  private get sessionId(): string {
    const name = this.ctx.id.name;
    if (!name) throw new Error("Session DO constructed without idFromName");
    return name;
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch (e) {
      console.error("Failed to send to browser socket:", e);
    }
  }

  // like broadcast(), but also lands in logBuffer so it survives to R2 and history replay
  private systemLog(...lines: string[]): void {
    this.logBuffer.push(...lines);
    this.logLineCount += lines.length;
    this.broadcast({ type: "LOGS", payload: lines });
  }

  private broadcast(message: ServerMessage): void {
    const serialized = JSON.stringify(message);
    this.browserSockets.forEach((ws) => {
      try {
        ws.send(serialized);
      } catch {
        this.browserSockets.delete(ws);
      }
    });
  }
}
