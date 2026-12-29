<script lang="ts">
    import { AGENT_CAPACITY, AGENT_PLAN_LIMITS, AGENT_SESSION_TIMING, VALID_SESSION_TYPES } from "@glua/shared";
    import { freshKey, navigate } from "../lib/stores";

    const KEY_PLACEHOLDER = "glua_YOUR_KEY";
    const free = AGENT_PLAN_LIMITS.free;
    const mins = (ms: number) => `${ms / 60_000} min`;

    let copied = "";

    $: key = $freshKey ?? KEY_PLACEHOLDER;

    $: addCommand = `claude mcp add --transport http glua https://mcp.glua.dev/mcp --header "Authorization: Bearer ${key}"`;

    $: configJson = JSON.stringify(
        {
            mcpServers: {
                glua: {
                    type: "http",
                    url: "https://mcp.glua.dev/mcp",
                    headers: { Authorization: `Bearer ${key}` },
                },
            },
        },
        null,
        2,
    );

    async function copy(text: string, which: string) {
        await navigator.clipboard.writeText(text);
        copied = which;
    }
</script>

<div class="flex items-start justify-center w-full h-full bg-gray-900 overflow-y-auto">
    <div class="w-full max-w-2xl px-6 py-12">
        <div class="flex items-baseline justify-between mb-2">
            <h1 class="text-2xl font-bold text-white">Use glua.dev with a coding agent</h1>
            <a href="/" class="text-indigo-400 hover:text-indigo-300 font-mono text-sm transition-colors shrink-0">← glua.dev</a>
        </div>
        <p class="text-gray-400 mb-8">Your agent boots a real Garry's Mod server, runs Lua on it, and reads the console output back, so it can check the code it writes instead of guessing.</p>

        <div class="bg-gray-800 rounded-lg p-6 mb-6">
            <h2 class="text-lg font-bold text-white mb-2">1. Get an API key</h2>

            {#if $freshKey}
                <p class="text-gray-300 text-sm">Your new key is filled into the commands below. It disappears when you leave or reload, so copy what you need now.</p>
            {:else}
                <p class="text-gray-300 text-sm">Create one on your <a href="/account" on:click|preventDefault={() => navigate("/account")} class="text-indigo-400 hover:text-indigo-300 transition-colors">account page</a>. The new key comes with a link back here, and the commands below will have it filled in.</p>
            {/if}
        </div>

        <div class="bg-gray-800 rounded-lg p-6 mb-6">
            <h2 class="text-lg font-bold text-white mb-4">2. Add the server to your agent</h2>

            <p class="text-gray-400 text-sm mb-2">Claude Code:</p>
            <div class="flex items-start gap-2">
                <pre class="bg-gray-900 rounded-md p-3 text-xs text-gray-300 whitespace-pre-wrap break-all flex-1 m-0"><code>{addCommand}</code></pre>
                <button on:click={() => copy(addCommand, "command")} class="bg-gray-700 hover:bg-gray-600 text-white text-sm font-bold py-1 px-3 rounded transition-colors shrink-0">{copied === "command" ? "Copied" : "Copy"}</button>
            </div>

            <p class="text-gray-400 text-sm mt-5 mb-2">Any other client that speaks streamable HTTP:</p>
            <div class="flex items-start gap-2">
                <pre class="bg-gray-900 rounded-md p-3 text-xs text-gray-300 overflow-x-auto flex-1 m-0"><code>{configJson}</code></pre>
                <button on:click={() => copy(configJson, "config")} class="bg-gray-700 hover:bg-gray-600 text-white text-sm font-bold py-1 px-3 rounded transition-colors shrink-0">{copied === "config" ? "Copied" : "Copy"}</button>
            </div>
        </div>

        <div class="bg-gray-800 rounded-lg p-6 mb-6">
            <h2 class="text-lg font-bold text-white mb-2">3. Ask it to test some GLua</h2>
            <p class="text-gray-300 text-sm mb-4">These are the tools your agent gets:</p>

            <dl class="text-sm divide-y divide-gray-700">
                <div class="py-2 flex gap-4"><dt class="text-gray-200 font-mono w-36 shrink-0">list_branches</dt><dd class="text-gray-400">The GMod branches it can run: {VALID_SESSION_TYPES.join(", ")}</dd></div>
                <div class="py-2 flex gap-4"><dt class="text-gray-200 font-mono w-36 shrink-0">start_session</dt><dd class="text-gray-400">Boots a server, which takes a minute or two</dd></div>
                <div class="py-2 flex gap-4"><dt class="text-gray-200 font-mono w-36 shrink-0">session_status</dt><dd class="text-gray-400">Checks whether a booting server is ready</dd></div>
                <div class="py-2 flex gap-4"><dt class="text-gray-200 font-mono w-36 shrink-0">run_code</dt><dd class="text-gray-400">Runs Lua on the server and returns the console output</dd></div>
                <div class="py-2 flex gap-4"><dt class="text-gray-200 font-mono w-36 shrink-0">read_console</dt><dd class="text-gray-400">Reads the server's console log, including output from timers and hooks that fired after a run</dd></div>
                <div class="py-2 flex gap-4"><dt class="text-gray-200 font-mono w-36 shrink-0">end_session</dt><dd class="text-gray-400">Closes the server, frees the slot, and returns a link to the session's log</dd></div>
            </dl>
        </div>

        <div class="bg-gray-800 rounded-lg p-6 mb-6">
            <h2 class="text-lg font-bold text-white mb-4">Limits</h2>

            <dl class="text-sm divide-y divide-gray-700">
                <div class="py-2 flex gap-4"><dt class="text-gray-200 w-44 shrink-0">Session length</dt><dd class="text-gray-400">{mins(AGENT_SESSION_TIMING.duration)}, no extensions</dd></div>
                <div class="py-2 flex gap-4"><dt class="text-gray-200 w-44 shrink-0">Idle cutoff</dt><dd class="text-gray-400">closed after {mins(AGENT_SESSION_TIMING.idleLimit)} without a run_code call</dd></div>
                <div class="py-2 flex gap-4"><dt class="text-gray-200 w-44 shrink-0">Sessions at once</dt><dd class="text-gray-400">{free.concurrentSessions} per key</dd></div>
                <div class="py-2 flex gap-4"><dt class="text-gray-200 w-44 shrink-0">Sessions per day</dt><dd class="text-gray-400">{free.sessionsPerDay} per key, resets at midnight UTC</dd></div>
                <div class="py-2 flex gap-4"><dt class="text-gray-200 w-44 shrink-0">Shared capacity</dt><dd class="text-gray-400">{AGENT_CAPACITY.maxTotal} agent sessions across everyone. When it's full, the agent is told to retry later.</dd></div>
            </dl>

            <p class="text-gray-500 text-sm mt-4">Agents have their own capacity, so they never take slots from people using glua.dev in the browser.</p>
        </div>

        <div class="bg-gray-800 rounded-lg p-6">
            <h2 class="text-lg font-bold text-white mb-2">Working on a real project?</h2>
            <p class="text-gray-300 text-sm">Consider <a href="https://github.com/CFC-Servers/GLuaTest/#using-gluatest-with-ai-coding-agents" class="text-indigo-400 hover:text-indigo-300 transition-colors">GLuaTest</a> instead. Its Claude Code plugin (and agent skill) runs a GMod server on your own machine with Docker, so there are no session or daily limits, and your agent can run your project's actual tests. That usually gets better results. glua.dev is best for quick experiments when you can't run containers locally.</p>
        </div>
    </div>
</div>
