export { SessionManager } from "./queue/manager";
export { GmodDev, GmodPrerelease, GmodPublic, GmodSixtyFour } from "./session/branches";

import { handleAccountRoute, isAccountRoute } from "./accounts/routes";
import type { Env } from "./env";
import { verifyTurnstileToken } from "./turnstile";
import { withObsHeader } from "./utils";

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

      const manager = env.SESSION_MANAGER.get(env.SESSION_MANAGER.idFromName("global-queue"));
      return manager.fetch(forwarded);
    }

    if (url.pathname.startsWith("/ws/")) {
      const sessionId = url.searchParams.get("session");
      const branch = url.searchParams.get("type") || "public";
      if (!sessionId) {
        return new Response("Missing 'session' param for WebSocket", { status: 400 });
      }

      let sessionBinding: DurableObjectNamespace;
      switch (branch) {
        case "sixty-four":
          sessionBinding = env.GMOD_SIXTYFOUR;
          break;
        case "prerelease":
          sessionBinding = env.GMOD_PRERELEASE;
          break;
        case "dev":
          sessionBinding = env.GMOD_DEV;
          break;
        default:
          sessionBinding = env.GMOD_PUBLIC;
      }

      const stub = sessionBinding.get(sessionBinding.idFromName(sessionId));
      return stub.fetch(forwarded);
    }

    // SPA fallback so client-routed pages like /account survive a refresh
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
