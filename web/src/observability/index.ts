import {
  buildErrorEmbed,
  buildQueueEnteredEmbed,
  buildSessionEndedEmbed,
  buildSessionStartedEmbed,
  buildWarningEmbed,
} from "./embeds";
import type { ErrorEvent, QueueEnteredEvent, SessionEndedEvent, SessionStartedEvent, WarningEvent } from "./types";
import { post } from "./webhook";

export { extractRequestContext, OBS_CONTEXT_HEADER, parseContext, serializeContext } from "./context";
export type { CapacitySnapshot, CloseReason, RequestContext } from "./types";

type Env = { DISCORD_WEBHOOK_URL?: string };

// Per-key token bucket, per isolate: folds repeated errors into one "+N suppressed" post
const THROTTLE_WINDOW_MS = 10 * 60_000;
const THROTTLE_MAX_PER_WINDOW = 3;
const buckets = new Map<string, { windowStart: number; used: number; suppressed: number }>();

/** -1 = suppress this post, >= 0 = post (value = suppressed count to fold in) */
function throttle(key: string): number {
  const now = Date.now();
  let bucket = buckets.get(key);

  if (!bucket || now - bucket.windowStart > THROTTLE_WINDOW_MS) {
    const suppressed = bucket?.suppressed ?? 0;
    bucket = { windowStart: now, used: 0, suppressed: 0 };
    buckets.set(key, bucket);
    if (buckets.size > 500) buckets.delete(buckets.keys().next().value as string);
    if (suppressed > 0) return suppressed;
  }

  if (bucket.used < THROTTLE_MAX_PER_WINDOW) {
    bucket.used++;
    return 0;
  }

  bucket.suppressed++;
  return -1;
}

export const notify = {
  sessionStarted: (env: Env, event: SessionStartedEvent) => post(env, { embeds: [buildSessionStartedEmbed(event)] }),

  sessionEnded: (env: Env, event: SessionEndedEvent) => post(env, { embeds: [buildSessionEndedEmbed(event)] }),

  queueEntered: (env: Env, event: QueueEnteredEvent) => post(env, { embeds: [buildQueueEnteredEmbed(event)] }),

  error: (env: Env, event: ErrorEvent) => {
    const suppressed = throttle(`error:${event.where}:${event.sessionId ?? ""}`);
    if (suppressed < 0) return Promise.resolve();

    return post(env, { embeds: [buildErrorEmbed(suppressed > 0 ? { ...event, suppressed } : event)] });
  },

  warning: (env: Env, event: WarningEvent) => {
    const suppressed = throttle(`warning:${event.title}`);
    if (suppressed < 0) return Promise.resolve();

    return post(env, { embeds: [buildWarningEmbed(suppressed > 0 ? { ...event, suppressed } : event)] });
  },
} as const;
