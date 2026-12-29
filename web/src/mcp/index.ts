import { createMcpHandler } from "agents/mcp/server";
import { extractRequestContext } from "../observability";
import { authenticateKey } from "./auth";
import type { McpEnv } from "./env";
import { createGluaServer } from "./server";

export default {
  async fetch(request: Request, env: McpEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/" && request.method === "GET") {
      return Response.redirect("https://glua.dev/mcp", 302);
    }

    if (url.pathname === "/mcp") {
      const key = await authenticateKey(request, env, ctx);
      if (!key) {
        return Response.json(
          { error: "Missing or invalid API key. Create one at https://glua.dev/account" },
          { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
        );
      }

      const handler = createMcpHandler(() => createGluaServer(env, key, extractRequestContext(request)), {
        route: "/mcp",
        allowedHostnames: ["mcp.glua.dev"],
      });

      return handler(request, env, ctx);
    }

    return new Response("Not found", { status: 404 });
  },
};
