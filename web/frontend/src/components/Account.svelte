<script lang="ts">
    import { onMount } from "svelte";

    interface KeyInfo {
        id: string;
        suffix: string;
        label: string | null;
        createdAt: number;
        lastUsedAt: number | null;
    }

    let state: "loading" | "signed-out" | "signed-in" | "unavailable" = "loading";
    let login = "";
    let plan = "free";
    let keys: KeyInfo[] = [];
    let error = "";
    let newKeyLabel = "";
    let mintedKey: string | null = null;
    let creating = false;
    let copied = "";

    $: addCommand = mintedKey
        ? `claude mcp add --transport http glua https://mcp.glua.dev/mcp --header "Authorization: Bearer ${mintedKey}"`
        : "";

    $: configJson = mintedKey
        ? JSON.stringify(
              {
                  mcpServers: {
                      glua: {
                          type: "http",
                          url: "https://mcp.glua.dev/mcp",
                          headers: { Authorization: `Bearer ${mintedKey}` },
                      },
                  },
              },
              null,
              2,
          )
        : "";

    onMount(async () => {
        if (new URLSearchParams(window.location.search).get("error") === "login-failed") {
            error = "GitHub sign-in failed. Please try again.";
            window.history.replaceState({}, "", "/account");
        }

        await refresh();
    });

    async function refresh() {
        try {
            const res = await fetch("/api/account");

            if (res.status === 401) {
                state = "signed-out";
                return;
            }

            if (!res.ok) {
                state = "unavailable";
                return;
            }

            ({ login, plan, keys } = await res.json());
            state = "signed-in";
        } catch (e) {
            console.error("Failed to load account:", e);
            state = "unavailable";
        }
    }

    async function createKey() {
        creating = true;
        error = "";

        try {
            const res = await fetch("/api/account/keys", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ label: newKeyLabel || undefined }),
            });

            const data = await res.json();

            if (!res.ok) {
                error = data.error ?? "Couldn't create the key. Try again in a moment.";
                return;
            }

            mintedKey = data.key;
            copied = "";
            newKeyLabel = "";

            await refresh();
        } catch (e) {
            console.error("Failed to create key:", e);
            error = "Couldn't reach the server. Try again in a moment.";
        } finally {
            creating = false;
        }
    }

    async function revokeKey(id: string) {
        error = "";

        try {
            const res = await fetch(`/api/account/keys/${id}`, { method: "DELETE" });

            if (!res.ok) {
                error = "Couldn't revoke the key. Try again in a moment.";
                return;
            }

            await refresh();
        } catch (e) {
            console.error("Failed to revoke key:", e);
            error = "Couldn't reach the server. Try again in a moment.";
        }
    }

    async function copy(text: string, which: string) {
        await navigator.clipboard.writeText(text);
        copied = which;
    }

    async function signOut() {
        try {
            await fetch("/auth/logout", { method: "POST" });
        } catch (e) {
            console.error("Failed to sign out:", e);
        }

        mintedKey = null;
        state = "signed-out";
    }

    function formatDate(ts: number): string {
        return new Date(ts).toLocaleDateString();
    }
</script>

<div class="flex items-start justify-center w-full h-full bg-gray-900 overflow-y-auto">
    <div class="w-full max-w-2xl px-6 py-12">
        <div class="flex items-baseline justify-between mb-8">
            <h1 class="text-2xl font-bold text-white">Account</h1>
            <a href="/" class="text-indigo-400 hover:text-indigo-300 font-mono text-sm transition-colors">← glua.dev</a>
        </div>

        {#if error}
            <p class="text-red-400 text-sm mb-6">{error}</p>
        {/if}

        {#if state === "loading"}
            <p class="text-gray-500 font-mono text-sm">Loading...</p>
        {:else if state === "unavailable"}
            <p class="text-gray-400 text-sm">Accounts are unavailable right now. Try again in a bit.</p>
        {:else if state === "signed-out"}
            <div class="bg-gray-800 rounded-lg p-8">
                <p class="text-gray-300 mb-4">Signing in gets you:</p>
                <ul class="text-gray-400 text-sm space-y-2 mb-6 list-disc list-inside">
                    <li><span class="text-gray-300">API keys</span>: plug glua.dev into your coding agent so it can test GLua in a real GMod server</li>
                    <li><span class="text-gray-300">Future perks</span>: accounts will get more generous limits</li>
                </ul>
                <div class="text-center">
                    <a href="/auth/login" class="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-3 px-8 rounded-lg transition-all duration-200">
                        <svg class="h-5 w-5 fill-current" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>
                        Sign in with GitHub
                    </a>
                </div>
            </div>
        {:else}
            <div class="bg-gray-800 rounded-lg p-6 mb-6 flex items-center justify-between">
                <div>
                    <p class="text-white font-mono">{login}</p>
                    <p class="text-gray-400 text-sm mt-1">Plan: <span class="text-indigo-300 font-mono">{plan}</span></p>
                </div>
                <button on:click={signOut} class="text-gray-400 hover:text-gray-200 text-sm transition-colors">Sign out</button>
            </div>

            <div class="bg-gray-800 rounded-lg p-6">
                <h2 class="text-lg font-bold text-white mb-1">API keys</h2>
                <p class="text-gray-500 text-sm mb-4">Your agent uses one of these to connect.</p>

                {#if mintedKey}
                    <div class="bg-gray-900 border border-indigo-500 rounded-md p-4 mb-4">
                        <p class="text-gray-300 text-sm mb-2">Copy this key now: it won't be shown again.</p>
                        <div class="flex items-center gap-2">
                            <code class="text-indigo-300 font-mono text-sm break-all flex-1">{mintedKey}</code>
                            <button on:click={() => copy(mintedKey ?? "", "key")} class="bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-bold py-1 px-3 rounded transition-colors shrink-0">{copied === "key" ? "Copied" : "Copy"}</button>
                        </div>

                        <p class="text-gray-400 text-sm mt-5 mb-2">Add it to Claude Code:</p>
                        <div class="flex items-start gap-2">
                            <pre class="bg-gray-800 rounded-md p-3 text-xs text-gray-300 overflow-x-auto whitespace-pre-wrap break-all flex-1 m-0"><code>{addCommand}</code></pre>
                            <button on:click={() => copy(addCommand, "command")} class="bg-gray-700 hover:bg-gray-600 text-white text-sm font-bold py-1 px-3 rounded transition-colors shrink-0">{copied === "command" ? "Copied" : "Copy"}</button>
                        </div>

                        <p class="text-gray-400 text-sm mt-4 mb-2">Or any MCP client that speaks streamable HTTP:</p>
                        <div class="flex items-start gap-2">
                            <pre class="bg-gray-800 rounded-md p-3 text-xs text-gray-300 overflow-x-auto flex-1 m-0"><code>{configJson}</code></pre>
                            <button on:click={() => copy(configJson, "config")} class="bg-gray-700 hover:bg-gray-600 text-white text-sm font-bold py-1 px-3 rounded transition-colors shrink-0">{copied === "config" ? "Copied" : "Copy"}</button>
                        </div>
                    </div>
                {/if}

                {#if keys.length === 0}
                    <p class="text-gray-500 text-sm mb-4">No active keys.</p>
                {:else}
                    <ul class="divide-y divide-gray-700 mb-4">
                        {#each keys as key (key.id)}
                            <li class="py-3 flex items-center justify-between gap-4">
                                <div class="min-w-0">
                                    <p class="text-gray-200 font-mono text-sm truncate">{key.label || "unnamed"} <span class="text-gray-500">(…{key.suffix})</span></p>
                                    <p class="text-gray-500 text-xs mt-1">Created {formatDate(key.createdAt)}{key.lastUsedAt ? ` · last used ${formatDate(key.lastUsedAt)}` : ""}</p>
                                </div>
                                <button on:click={() => revokeKey(key.id)} class="text-red-400 hover:text-red-300 text-sm transition-colors shrink-0">Revoke</button>
                            </li>
                        {/each}
                    </ul>
                {/if}

                <form on:submit|preventDefault={createKey} class="flex gap-2">
                    <input bind:value={newKeyLabel} placeholder="Label (optional)" maxlength="64" class="flex-1 bg-gray-700 border border-gray-600 text-white rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                    <button type="submit" disabled={creating} class="bg-indigo-600 hover:bg-indigo-500 text-white font-bold py-2 px-4 rounded-md text-sm transition-colors disabled:bg-gray-500 disabled:cursor-wait">New key</button>
                </form>
            </div>
        {/if}
    </div>
</div>
