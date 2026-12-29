import { VALID_SESSION_TYPES } from "@glua/shared";
import { AGENT_CAPACITY, AGENT_PLAN_LIMITS, AGENT_SESSION_TIMING } from "../constants";

const mins = (ms: number) => `${ms / 60_000} min`;

/** The human-facing page at mcp.glua.dev, limits are rendered from the same constants the workers enforce */
export function renderLandingPage(): string {
  const free = AGENT_PLAN_LIMITS.free;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>glua.dev MCP server</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #111827; color: #d1d5db; font: 16px/1.6 ui-sans-serif, system-ui, sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 48px 24px 96px; }
  h1 { color: #fff; font-size: 2rem; margin: 0 0 4px; }
  h1 a { color: #818cf8; text-decoration: none; }
  h2 { color: #fff; font-size: 1.2rem; margin: 40px 0 12px; }
  p { margin: 0 0 12px; }
  .sub { color: #9ca3af; }
  code { background: #1f2937; border-radius: 4px; padding: 2px 6px; font-size: 0.9em; }
  pre { background: #1f2937; border-radius: 8px; padding: 16px; overflow-x: auto; font-size: 0.85rem; line-height: 1.5; }
  pre code { background: none; padding: 0; }
  table { border-collapse: collapse; width: 100%; font-size: 0.95rem; }
  th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid #374151; }
  th { color: #9ca3af; font-weight: 600; }
  td:first-child { color: #e5e7eb; white-space: nowrap; }
  a { color: #818cf8; }
  .card { background: rgba(31, 41, 55, 0.5); border: 1px solid #374151; border-radius: 12px; padding: 20px 24px; margin: 16px 0; }
</style>
</head>
<body>
<main>
  <h1><a href="https://glua.dev">glua.dev</a> MCP server</h1>
  <p class="sub">Let your coding agent write and test GLua on a real Garry's Mod server.</p>

  <h2>What it does</h2>
  <p>Each session boots a real dedicated GMod server in a container. Your agent runs Lua in the server realm with <code>run_code</code> and reads the console output back, so it can actually verify the code it writes instead of guessing.</p>

  <h2>Setup</h2>
  <p>You need an API key: sign in at <a href="https://glua.dev/account">glua.dev/account</a> (free, via GitHub) and create one. The key is shown once, along with these same commands with your key already filled in.</p>
  <p>Claude Code:</p>
  <pre><code>claude mcp add --transport http glua https://mcp.glua.dev/mcp \\
  --header "Authorization: Bearer glua_YOUR_KEY"</code></pre>
  <p>Any client that speaks streamable HTTP:</p>
  <pre><code>{
  "mcpServers": {
    "glua": {
      "type": "http",
      "url": "https://mcp.glua.dev/mcp",
      "headers": { "Authorization": "Bearer glua_YOUR_KEY" }
    }
  }
}</code></pre>

  <h2>Tools</h2>
  <table>
    <tr><th>Tool</th><th>What it does</th></tr>
    <tr><td>list_branches</td><td>The GMod branches you can run: ${VALID_SESSION_TYPES.join(", ")}</td></tr>
    <tr><td>start_session</td><td>Boots a server and returns a session id (booting takes a minute or two)</td></tr>
    <tr><td>session_status</td><td>Reports whether a booting session is ready</td></tr>
    <tr><td>run_code</td><td>Runs Lua server-side and returns the console output</td></tr>
    <tr><td>end_session</td><td>Closes the session and frees the slot</td></tr>
  </table>

  <h2>Limits</h2>
  <div class="card">
    <table>
      <tr><td>Session length</td><td>${mins(AGENT_SESSION_TIMING.duration)}, no extensions</td></tr>
      <tr><td>Idle cutoff</td><td>closed after ${mins(AGENT_SESSION_TIMING.idleLimit)} without a run_code call</td></tr>
      <tr><td>Concurrent sessions</td><td>${free.concurrentSessions} per key</td></tr>
      <tr><td>Sessions per day</td><td>${free.sessionsPerDay} per key, resets at midnight UTC</td></tr>
      <tr><td>Agent capacity</td><td>${AGENT_CAPACITY.maxTotal} sessions total across all keys, no queue: at capacity you get "retry later"</td></tr>
    </table>
  </div>
  <p class="sub">Agents get their own capacity pool, so they never take slots from people using <a href="https://glua.dev">glua.dev</a> in the browser.</p>

  <h2>Working on a real project?</h2>
  <p>Consider <a href="https://github.com/CFC-Servers/GLuaTest/#using-gluatest-with-ai-coding-agents">GLuaTest</a> instead: its Claude Code plugin (and agent skill) runs a GMod server on your own machine via Docker, so there are no session or daily limits, and your agent can run your project's actual test suite rather than throwaway snippets. That usually gets better results. This hosted server is best for quick experiments when you can't run containers locally.</p>
</main>
</body>
</html>`;
}
