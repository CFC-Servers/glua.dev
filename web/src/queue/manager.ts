import { DurableObject } from "cloudflare:workers";
import type { SessionType } from "@glua/shared";
import { AGENT_CAPACITY, MAX_SESSIONS_PER_IP, VALID_SESSION_TYPES } from "@glua/shared";
import { CAPACITY, QUEUE_TIMING, SESSION_TIMING } from "../constants";
import type { Env } from "../env";
import { type CapacitySnapshot, notify, OBS_CONTEXT_HEADER, parseContext } from "../observability";
import { hashIP, readSessionLogs, sessionStub } from "../utils";
import {
  BUILDS_KEY,
  QUEUE_PREFIX,
  queueKey,
  RESOLVED_PREFIX,
  resolvedKey,
  SESSION_PREFIX,
  sessionKey,
  stripResolvedPrefix,
  stripSessionPrefix,
} from "./storage-keys";
import type { ActiveSession, BranchBuilds, QueueEntry, ResolvedTicket, SessionOrigin } from "./types";

const STALE_SESSION_CUTOFF = SESSION_TIMING.hardLimit + 60_000;
const MAX_TICKETS_PER_IP = 3;

const POOL_MAX: Record<SessionOrigin, number> = { web: CAPACITY.maxTotal, mcp: AGENT_CAPACITY.maxTotal };

/**
 * Global singleton that manages session allocation and the waiting queue
 *
 * When a user requests a session, this DO either allocates one immediately (if capacity allows) or puts them in a FIFO queue
 * When a session closes, the next person in line gets promoted
 *
 * Keyed as `idFromName("global-queue")`, there's exactly one of these
 */
export class SessionManager extends DurableObject<Env> {
  private activeSessions: Map<string, ActiveSession>;
  private waitingQueue: QueueEntry[];
  private resolvedTickets: Map<string, ResolvedTicket>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.activeSessions = new Map();
    this.waitingQueue = [];
    this.resolvedTickets = new Map();

    ctx.blockConcurrencyWhile(async () => {
      const stored = await ctx.storage.list<Partial<ActiveSession>>({ prefix: SESSION_PREFIX });
      for (const [key, value] of stored) {
        const sessionId = stripSessionPrefix(key);
        this.activeSessions.set(sessionId, {
          type: (value.type ?? "public") as SessionType,
          ip: value.ip ?? "unknown",
          createdAt: value.createdAt ?? 0,
          origin: value.origin,
          keyId: value.keyId,
          claimedAt: value.claimedAt,
        });
      }

      this.pruneStaleSessions();

      const now = Date.now();
      const expiredKeys: string[] = [];

      const queueStored = await ctx.storage.list<QueueEntry>({ prefix: QUEUE_PREFIX });
      for (const [key, entry] of queueStored) {
        if (now - entry.createdAt > QUEUE_TIMING.entryTtl) {
          expiredKeys.push(key);
        } else {
          this.waitingQueue.push(entry);
        }
      }

      const resolvedStored = await ctx.storage.list<ResolvedTicket>({ prefix: RESOLVED_PREFIX });
      for (const [key, value] of resolvedStored) {
        if (now - value.createdAt > QUEUE_TIMING.resolvedTtl) {
          expiredKeys.push(key);
        } else {
          this.resolvedTickets.set(stripResolvedPrefix(key), value);
        }
      }

      if (expiredKeys.length > 0) {
        await ctx.storage.delete(expiredKeys);
      }

      if (this.waitingQueue.length > 0 || this.resolvedTickets.size > 0) {
        await ctx.storage.setAlarm(Date.now() + QUEUE_TIMING.cleanupInterval);
      }
    });
  }

  // ── Routing ──

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    switch (url.pathname) {
      case "/internal/capacity":
        return this.handleCapacity(url);
      case "/api/request-session":
        return this.handleRequestSession(request, url);
      case "/api/queue-status":
        return this.handleQueueStatus(url);
      case "/api/session-status":
        return this.handleSessionStatus(url);
      case "/api/broadcast":
        return this.handleBroadcast(request);
      default:
        return new Response("Not found", { status: 404 });
    }
  }

  private async handleBroadcast(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    const token = this.env.BROADCAST_TOKEN;
    const auth = request.headers.get("Authorization");
    if (!token || auth !== `Bearer ${token}`) {
      return new Response("Unauthorized", { status: 401 });
    }

    const body = await request.json<{ message?: string }>().catch(() => ({}) as { message?: string });
    const message = body.message;
    if (typeof message !== "string" || message.length === 0) {
      return Response.json({ error: "Missing 'message' string in body" }, { status: 400 });
    }

    this.pruneStaleSessions();
    const entries = Array.from(this.activeSessions.entries());
    const results = await Promise.allSettled(
      entries.map(async ([sessionId, entry]) => {
        const stub = sessionStub(this.env, entry.type, sessionId);
        await stub.fetch("http://do/internal/broadcast", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message }),
        });
      }),
    );

    const delivered = results.filter((r) => r.status === "fulfilled").length;
    return Response.json({ sessions: entries.length, delivered });
  }

  // ── Route handlers ──

  private handleCapacity(url: URL): Response {
    const branch = url.searchParams.get("branch");
    if (!branch) return new Response("Missing branch", { status: 400 });

    const origin = url.searchParams.get("origin") === "mcp" ? "mcp" : "web";

    return Response.json(this.snapshotFor(branch, origin));
  }

  private async handleRequestSession(request: Request, url: URL): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    this.pruneStaleSessions();

    const sessionType = (url.searchParams.get("type") || "public") as SessionType;
    if (!VALID_SESSION_TYPES.includes(sessionType)) {
      return Response.json({ error: "Invalid session type" }, { status: 400 });
    }

    const rawIP = request.headers.get("CF-Connecting-IP");
    if (!rawIP) {
      // CF always populates this header in production, so getting here means an unusual proxy setup or a Cloudflare bug
      // Either way it breaks our per-IP rate limiting, so we want to know about it
      this.notifyAsync(
        notify.warning(this.env, {
          title: "Missing CF-Connecting-IP",
          description:
            "A request reached SessionManager without a CF-Connecting-IP header, so per-IP rate limiting is disabled for this session",
          context: parseContext(request.headers.get(OBS_CONTEXT_HEADER)),
        }),
      );
    }

    const clientIP = rawIP ? await hashIP(rawIP) : "unknown";

    if (clientIP !== "unknown" && this.countWhere((e) => e.ip === clientIP) >= MAX_SESSIONS_PER_IP) {
      const obsContext = parseContext(request.headers.get(OBS_CONTEXT_HEADER));
      this.notifyAsync(
        notify.warning(this.env, {
          title: "IP rate limit hit",
          description: `Tried to open a **${sessionType}** session past the per-IP limit of **${MAX_SESSIONS_PER_IP}**.`,
          context: obsContext,
        }),
      );
      return Response.json({ status: "IP_LIMIT", limit: MAX_SESSIONS_PER_IP }, { status: 429 });
    }

    // ticket flooding starves the queue container-free: promoted-but-unclaimed tickets hold capacity
    if (clientIP !== "unknown" && this.waitingQueue.filter((w) => w.ip === clientIP).length >= MAX_TICKETS_PER_IP) {
      return Response.json({ error: "Too many queued tickets from this IP." }, { status: 429 });
    }

    if (this.hasCapacity(sessionType, "web")) {
      const sessionId = crypto.randomUUID();
      await this.persistSession(sessionId, sessionType, clientIP);
      return Response.json({ status: "READY", sessionId });
    }

    const ticketId = crypto.randomUUID();
    const entry: QueueEntry = { ticketId, sessionType, ip: clientIP, createdAt: Date.now() };
    this.waitingQueue.push(entry);
    await this.ctx.storage.put(queueKey(ticketId), entry);
    await this.ctx.storage.setAlarm(Date.now() + QUEUE_TIMING.cleanupInterval);
    const position = this.waitingQueue.filter((w) => w.sessionType === sessionType).length;

    const obsContext = parseContext(request.headers.get(OBS_CONTEXT_HEADER));
    if (obsContext) {
      this.notifyAsync(
        notify.queueEntered(this.env, {
          sessionType,
          position,
          capacity: this.snapshotFor(sessionType, "web"),
          context: obsContext,
        }),
      );
    }

    return Response.json({ status: "QUEUED", ticketId, position }, { status: 202 });
  }

  /** Session requests from the MCP worker over RPC: agents draw from their own small pool and never queue */
  async requestMcpSession(
    type: SessionType,
    keyId: string,
    maxConcurrent: number,
  ): Promise<
    | { status: "READY"; sessionId: string }
    | { status: "KEY_CONCURRENT_LIMIT"; open: { type: SessionType; sessionId: string }[] }
    | { status: "AT_CAPACITY" }
  > {
    this.pruneStaleSessions();

    const open = Array.from(this.activeSessions)
      .filter(([, entry]) => entry.keyId === keyId)
      .map(([sessionId, entry]) => ({ type: entry.type, sessionId }));

    if (open.length >= maxConcurrent) {
      return { status: "KEY_CONCURRENT_LIMIT", open };
    }

    if (!this.hasCapacity(type, "mcp")) {
      return { status: "AT_CAPACITY" };
    }

    const sessionId = crypto.randomUUID();
    await this.persistSession(sessionId, type, "mcp", { origin: "mcp", keyId });

    return { status: "READY", sessionId };
  }

  /** Called by a session DO over RPC when its container reports which build it runs */
  async recordBuild(type: SessionType, build: string): Promise<void> {
    const builds = await this.branchBuilds();
    if (builds[type] === build) return;

    await this.ctx.storage.put(BUILDS_KEY, { ...builds, [type]: build });
  }

  async branchBuilds(): Promise<BranchBuilds> {
    return (await this.ctx.storage.get<BranchBuilds>(BUILDS_KEY)) ?? {};
  }

  private handleQueueStatus(url: URL): Response {
    const ticketId = url.searchParams.get("ticketId");
    if (!ticketId) return new Response("Missing ticketId", { status: 400 });

    const resolved = this.resolvedTickets.get(ticketId);
    if (resolved) {
      this.resolvedTickets.delete(ticketId);
      void this.ctx.storage.delete(resolvedKey(ticketId));
      return Response.json({ status: "READY", sessionId: resolved.sessionId, sessionType: resolved.sessionType });
    }

    const entry = this.waitingQueue.find((p) => p.ticketId === ticketId);
    if (!entry) {
      return Response.json({ error: "Ticket not found or already processed." }, { status: 404 });
    }

    const position =
      this.waitingQueue.filter((w) => w.sessionType === entry.sessionType).findIndex((w) => w.ticketId === ticketId) +
      1;

    return Response.json({ status: "QUEUED", position });
  }

  /**
   * Called by a session DO over RPC when its session ends, freeing the slot and promoting whoever we can
   * RPC rather than a routed endpoint so it's unreachable from the edge: there's no URL to spoof and no request body to validate
   */
  async sessionClosed(sessionId: string): Promise<void> {
    await this.removeSession(sessionId);
    await this.drainQueue();
  }

  /**
   * Called by a session DO over RPC before its first provision: confirms this id was allocated
   * here for this branch — a made-up session id can't start a container — and marks the session
   * claimed so an abandoned promotion frees its capacity slot after the claim window
   */
  async verifyAllocation(sessionId: string, type: SessionType): Promise<boolean> {
    this.pruneStaleSessions();
    const entry = this.activeSessions.get(sessionId);
    if (!entry || entry.type !== type) return false;
    if (!entry.claimedAt) {
      entry.claimedAt = Date.now();
      this.activeSessions.set(sessionId, entry);
      await this.ctx.storage.put(sessionKey(sessionId), entry);
    }
    return true;
  }

  /**
   * Promotes waiting tickets into freed capacity, oldest-first, across all branches
   *
   * A close often frees a slot for a branch other than the one that closed (total capacity is the usual bottleneck, not per-branch), so we can't just match the closed session's type
   * Each promotion bumps the active counts, so the next hasCapacity check sees the updated numbers and we never over-allocate
   * We skip (rather than stop at) a waiter whose branch is currently full so a full branch at the head of the queue doesn't block a waiter behind it whose branch has room
   */
  private async drainQueue(): Promise<void> {
    let i = 0;
    while (i < this.waitingQueue.length) {
      const entry = this.waitingQueue[i];
      if (!this.hasCapacity(entry.sessionType, "web")) {
        i++;
        continue;
      }

      this.waitingQueue.splice(i, 1);
      const newSessionId = crypto.randomUUID();
      await this.persistSession(newSessionId, entry.sessionType, entry.ip);
      const resolved: ResolvedTicket = {
        sessionId: newSessionId,
        sessionType: entry.sessionType,
        createdAt: Date.now(),
      };

      this.resolvedTickets.set(entry.ticketId, resolved);
      await this.ctx.storage.put(resolvedKey(entry.ticketId), resolved);
      await this.ctx.storage.delete(queueKey(entry.ticketId));
      // Don't advance i: splice shifted the next entry down into this slot
    }
  }

  private async handleSessionStatus(url: URL): Promise<Response> {
    const sessionId = url.searchParams.get("session");
    if (!sessionId) {
      return Response.json({ status: "not-found" }, { status: 404 });
    }

    this.pruneStaleSessions();

    const active = this.activeSessions.get(sessionId);
    if (active) {
      return Response.json({ status: "active", sessionType: active.type });
    }

    const logs = await readSessionLogs(this.env.LOG_BUCKET, sessionId);
    const sessionKey = `sessions/${sessionId}/session.json`;
    const sessionObject = await this.env.LOG_BUCKET.get(sessionKey);
    if (logs.length === 0 && !sessionObject) {
      return Response.json({ status: "not-found" }, { status: 404 });
    }

    const sessionData = sessionObject ? JSON.parse(await sessionObject.text()) : {};
    return Response.json({
      status: "ended",
      logs,
      scripts: sessionData.scripts || {},
      metadata: sessionData.metadata || null,
    });
  }

  // ── Capacity tracking ──

  private notifyAsync(promise: Promise<unknown>): void {
    this.ctx.waitUntil(promise);
  }

  private countWhere(pred: (entry: ActiveSession) => boolean): number {
    let count = 0;
    for (const entry of this.activeSessions.values()) {
      if (pred(entry)) count++;
    }

    return count;
  }

  /** Web and agent sessions share the per-branch ceilings (containers are the real limit) but draw from separate total pools */
  private hasCapacity(type: SessionType, origin: SessionOrigin): boolean {
    this.pruneStaleSessions();
    const branchMax = CAPACITY.maxPerType[type] ?? 2;

    return (
      this.countWhere((e) => e.type === type) < branchMax &&
      this.countWhere((e) => (e.origin ?? "web") === origin) < POOL_MAX[origin]
    );
  }

  private snapshotFor(branch: string, origin: SessionOrigin): CapacitySnapshot {
    this.pruneStaleSessions();
    return {
      branch,
      origin,
      branchUsed: this.countWhere((e) => e.type === branch),
      branchMax: CAPACITY.maxPerType[branch as SessionType] ?? 2,
      totalUsed: this.countWhere((e) => (e.origin ?? "web") === origin),
      totalMax: POOL_MAX[origin],
      queueDepth: this.waitingQueue.length,
    };
  }

  private pruneStaleSessions(): void {
    const now = Date.now();
    const staleCutoff = now - STALE_SESSION_CUTOFF;
    // unclaimed allocations (user never connected) free their slot after the ticket claim window
    const unclaimedCutoff = now - QUEUE_TIMING.resolvedTtl;
    const stale: string[] = [];
    for (const [sessionId, entry] of this.activeSessions) {
      if (entry.createdAt < (entry.claimedAt ? staleCutoff : unclaimedCutoff)) stale.push(sessionId);
    }

    if (stale.length === 0) return;
    for (const sessionId of stale) {
      this.activeSessions.delete(sessionId);
    }

    this.notifyAsync(this.ctx.storage.delete(stale.map(sessionKey)).then(() => undefined));
  }

  // ── Storage helpers ──

  private async persistSession(
    sessionId: string,
    type: SessionType,
    ip: string,
    extra?: Pick<ActiveSession, "origin" | "keyId">,
  ) {
    const entry: ActiveSession = { type, ip, createdAt: Date.now(), ...extra };
    this.activeSessions.set(sessionId, entry);
    await this.ctx.storage.put(sessionKey(sessionId), entry);
  }

  private async removeSession(sessionId: string) {
    this.activeSessions.delete(sessionId);
    await this.ctx.storage.delete(sessionKey(sessionId));
  }

  // ── TTL cleanup ──

  async alarm() {
    const now = Date.now();
    const expiredKeys: string[] = [];

    this.waitingQueue = this.waitingQueue.filter((entry) => {
      if (now - entry.createdAt > QUEUE_TIMING.entryTtl) {
        expiredKeys.push(queueKey(entry.ticketId));
        return false;
      }

      return true;
    });

    for (const [ticketId, resolved] of this.resolvedTickets) {
      if (now - resolved.createdAt > QUEUE_TIMING.resolvedTtl) {
        this.resolvedTickets.delete(ticketId);
        expiredKeys.push(resolvedKey(ticketId));
      }
    }

    if (expiredKeys.length > 0) {
      await this.ctx.storage.delete(expiredKeys);
    }

    // Self-heal: a lost close notification (e.g. a session DO that crashed before its sessionClosed RPC landed)
    // can free capacity without triggering a drain, stranding waiters behind idle slots
    // drainQueue re-checks capacity (which prunes stale sessions) and promotes anyone it can
    if (this.waitingQueue.length > 0) {
      await this.drainQueue();
    }

    if (this.waitingQueue.length > 0 || this.resolvedTickets.size > 0) {
      await this.ctx.storage.setAlarm(Date.now() + QUEUE_TIMING.cleanupInterval);
    }
  }
}
