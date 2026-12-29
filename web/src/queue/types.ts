import type { SessionType } from "@glua/shared";

export interface QueueEntry {
  ticketId: string;
  sessionType: SessionType;
  ip: string;
  createdAt: number;
}

export interface ResolvedTicket {
  sessionId: string;
  sessionType: SessionType;
  createdAt: number;
}

export type SessionOrigin = "web" | "mcp";

/** Steam build id each branch reported the last time it booted */
export type BranchBuilds = Partial<Record<SessionType, string>>;

export interface ActiveSession {
  type: SessionType;
  ip: string;
  createdAt: number;
  /** Sessions persisted before origins existed have no value and count as web */
  origin?: SessionOrigin;
  /** The API key that opened the session, set only when origin is mcp */
  keyId?: string;
  /** Set when the session DO verifies the allocation, right before it provisions */
  claimedAt?: number;
}
