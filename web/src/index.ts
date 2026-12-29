export { SessionManager } from "./queue/manager";
export { GmodDev, GmodPrerelease, GmodPublic, GmodSixtyFour } from "./session/branches";

import { type SessionType, VALID_SESSION_TYPES } from "@glua/shared";
import { handleAccountRoute, isAccountRoute } from "./accounts/routes";
import type { Env } from "./env";
import { verifyTurnstileToken } from "./turnstile";
import { managerStub, sessionStub, withObsHeader } from "./utils";

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Account routes must run before withObsHeader: its new Request() wrap eats the body in workerd, and these routes read bodies
    if (isAccountRoute(url.pathname)) {
      return handleAccountRoute(request, env);
    }

    const forwarded = withObsHeader(request);

    if (url.pathname.startsWith("/api/")) {
      if (url.pathname === "/api/request-session" && request.method === "POST") {
        if (!env.TURNSTILE_SECRET) {
          console.error("[turnstile] TURNSTILE_SECRET is not set, refusing session requests");
          return Response.json({ error: "Session requests are unavailable" }, { status: 503 });
        }

        const verdict = await verifyTurnstileToken(env.TURNSTILE_SECRET, request);
        if (!verdict.ok) {
          console.warn(`[turnstile] rejected session request: ${verdict.reason}`);
          return Response.json({ status: "TURNSTILE_FAILED" }, { status: 403 });
        }
      }

      return managerStub(env).fetch(forwarded);
    }

    if (url.pathname.startsWith("/ws/")) {
      const sessionId = url.searchParams.get("session");
      const branch = url.searchParams.get("type") || "public";
      if (!sessionId || !SESSION_ID_RE.test(sessionId)) {
        return new Response("Invalid 'session' param for WebSocket", { status: 400 });
      }
      if (!VALID_SESSION_TYPES.includes(branch as SessionType)) {
        return new Response("Invalid 'type' param for WebSocket", { status: 400 });
      }

      // reject foreign-page WS upgrades; the agent sends no Origin and is token-gated
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin && !LOCAL_ORIGIN_RE.test(origin)) {
        return new Response("Forbidden", { status: 403 });
      }

      return sessionStub(env, branch, sessionId).fetch(forwarded);
    }

    // SPA fallback so client-routed pages like /account survive a refresh
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
