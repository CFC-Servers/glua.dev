import type { CloseReason } from "@glua/shared";
import type { SessionOrigin } from "../queue/types";

export type { CloseReason };

export interface RequestContext {
  ip: string;
  country?: string;
  region?: string;
  city?: string;
  colo?: string;
  asn?: number;
  asOrganization?: string;
  userAgent?: string;
}

export interface CapacitySnapshot {
  branch: string;
  origin: SessionOrigin;
  branchUsed: number;
  branchMax: number;
  totalUsed: number;
  totalMax: number;
  queueDepth: number;
}

export interface SessionStartedEvent {
  sessionId: string;
  branch: string;
  origin: SessionOrigin;
  context: RequestContext;
  capacity?: CapacitySnapshot;
}

export interface SessionEndedEvent {
  sessionId: string;
  branch: string;
  origin: SessionOrigin;
  reason: CloseReason;
  startedAt?: number;
  endedAt: number;
  scriptCount: number;
  logLineCount: number;
  extensionGranted: boolean;
  /** Container process exit code, when the session ended because the container stopped */
  exitCode?: number;
  /** "exit" for a clean stop, "runtime_signal" for a killed process */
  exitReason?: string;
  /** How many times we tried to launch the container, including the first attempt */
  startAttempts?: number;
  context?: RequestContext;
  capacity?: CapacitySnapshot;
}

export interface QueueEnteredEvent {
  sessionType: string;
  position: number;
  capacity: CapacitySnapshot;
  context: RequestContext;
}

export interface ErrorEvent {
  where: string;
  error: unknown;
  sessionId?: string;
  branch?: string;
  context?: RequestContext;
  /** Set by the notify throttle: how many repeats were folded into this post */
  suppressed?: number;
}

export interface WarningEvent {
  title: string;
  description: string;
  context?: RequestContext;
  /** Set by the notify throttle: how many repeats were folded into this post */
  suppressed?: number;
}
