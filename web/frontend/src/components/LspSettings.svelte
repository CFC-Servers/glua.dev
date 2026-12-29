<script lang="ts">
    import { lspSettings } from "../lib/lsp";

    let open = false;
    let popoverBoundary: HTMLDivElement;

    function closeWhenClickLandsOutside(e: MouseEvent) {
        if (!popoverBoundary?.contains(e.target)) open = false;
    }
</script>

<svelte:window on:click={closeWhenClickLandsOutside} />

<div class="relative mr-auto" bind:this={popoverBoundary}>
    <button
        on:click={() => (open = !open)}
        title="Editor settings"
        class="flex items-center rounded-md bg-gray-700 p-2 text-white transition-colors duration-200 hover:bg-indigo-600 cursor-pointer"
    >
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none" stroke="currentColor"
            stroke-width="1.5" stroke-linecap="round" class="w-4 h-4">
            <path d="M3 5.5h8.5M15.5 5.5H17M3 10h3M10 10h7M3 14.5h10.5" />
            <circle cx="13.5" cy="5.5" r="1.8" />
            <circle cx="7" cy="10" r="1.8" />
            <circle cx="15.5" cy="14.5" r="1.8" />
        </svg>
    </button>

    {#if open}
        <div class="absolute bottom-full left-0 mb-2 w-60 rounded-lg border border-gray-700 bg-gray-800 p-3 shadow-xl">
            <p class="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">Editor features</p>
            <label class="flex cursor-pointer items-center justify-between py-1.5 text-sm text-gray-300">
                <span>Hover documentation</span>
                <input type="checkbox" bind:checked={$lspSettings.hover} class="accent-indigo-500" />
            </label>
            <label class="flex cursor-pointer items-center justify-between py-1.5 text-sm text-gray-300">
                <span>Completion docs panel</span>
                <input type="checkbox" bind:checked={$lspSettings.completionDocs} class="accent-indigo-500" />
            </label>
            <p class="pb-1.5 text-xs text-gray-400">Alt with ↑ or ↓ scrolls the docs. Alt+Enter opens the wiki page.</p>
            <label class="flex cursor-pointer items-center justify-between py-1.5 text-sm text-gray-300">
                <span>Error highlighting</span>
                <input type="checkbox" bind:checked={$lspSettings.diagnostics} class="accent-indigo-500" />
            </label>
        </div>
    {/if}
</div>
