import { createMcpHandler } from "agents/mcp/server";
import { authenticateKey } from "./auth";
import type { McpEnv } from "./env";
import { renderLandingPage } from "./landing";
import { createGluaServer } from "./server";

export default {
  async fetch(request: Request, env: McpEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/" && request.method === "GET") {
      return new Response(renderLandingPage(), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }

    if (url.pathname === "/mcp") {
      const key = await authenticateKey(request, env, ctx);
      if (!key) {
        return Response.json(
          { error: "Missing or invalid API key. Create one at https://glua.dev/account" },
          { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
        );
      }

      const handler = createMcpHandler(() => createGluaServer(env, key), {
        route: "/mcp",
        allowedHostnames: ["mcp.glua.dev"],
      });

      return handler(request, env, ctx);
    }

    return new Response("Not found", { status: 404 });
  },
};
