<script lang="ts">
  import { onMount, afterUpdate } from "svelte";
  import Account from "./components/Account.svelte";
  import Modal from "./components/Modal.svelte";
  import IPLimited from "./components/IPLimited.svelte";
  import Console from "./components/Console.svelte";
  import Editor from "./components/Editor.svelte";
  import ScriptViewer from "./components/ScriptViewer.svelte";
  import McpSetup from "./components/McpSetup.svelte";
  import { isEditorOpen, path, sessionState, scriptMap, sessionMetadata } from "./lib/stores";

  type View = "modal" | "loading" | "not-found" | "console" | "ip-limited" | "account" | "mcp";

  const PAGE_VIEWS: Record<string, View> = { "/account": "account", "/mcp": "mcp" };

  let sessionId: string | null = null;
  let activeSessionType: string | null = null;
  let socket: WebSocket | null = null;
  let view: View = "modal";

  $: view = PAGE_VIEWS[$path] ?? "modal";
  let ipLimit = 2;
  let readonlyLogs: string | null = null;
  let editorPanel: HTMLElement;
  let consolePanel: HTMLElement;
  let resizing = false;

  const EDITOR_WIDTH_KEY = "glua-editor-width";
  const EDITOR_OPEN_KEY = "glua-editor-open";

  function updatePanelWidths() {
    if (!consolePanel || resizing) return;

    // On mobile, the layout is handled entirely by Tailwind responsive classes.
    // Clear any inline widths so the CSS can take over when crossing the breakpoint.
    const isDesktop = window.matchMedia("(min-width: 768px)").matches;
    if (!isDesktop) {
      consolePanel.style.width = "";
      if (editorPanel) editorPanel.style.width = "";
      return;
    }

    if ($isEditorOpen) {
      const savedWidth = localStorage.getItem(EDITOR_WIDTH_KEY) || "33%";
      const consoleWidth = `calc(100% - ${savedWidth})`;
      consolePanel.style.width = consoleWidth;
      if (editorPanel) editorPanel.style.width = savedWidth;
    } else {
      consolePanel.style.width = "100%";
    }
  }

  onMount(() => {
    const params = new URLSearchParams(window.location.search);
    const urlSessionId = params.get("session");
    if (urlSessionId) {
      view = "loading";
      loadSession(urlSessionId);
    }

    const editorOpen = localStorage.getItem(EDITOR_OPEN_KEY);
    isEditorOpen.set(editorOpen === null ? true : JSON.parse(editorOpen));

    const handleKeydown = (e: KeyboardEvent) => {
      if (e.key === "." && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        isEditorOpen.update((open) => !open);
      }
    };
    const handleResize = () => updatePanelWidths();
    const handlePopState = () => path.set(window.location.pathname);
    window.addEventListener("keydown", handleKeydown);
    window.addEventListener("resize", handleResize);
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("keydown", handleKeydown);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("popstate", handlePopState);
    };
  });

  afterUpdate(() => {
    updatePanelWidths();
  });

  let suppressNextEditorPersist = false;
  isEditorOpen.subscribe((open) => {
    if (suppressNextEditorPersist) {
      suppressNextEditorPersist = false;
      return;
    }
    localStorage.setItem(EDITOR_OPEN_KEY, JSON.stringify(open));
  });

  async function loadSession(id: string) {
    try {
      const res = await fetch(`/api/session-status?session=${id}`);
      const data = await res.json();

      if (data.status === "active") {
        connectWebSocket(id, data.sessionType);
        return;
      }

      if (data.status === "ended") {
        sessionId = id;
        readonlyLogs = data.logs;
        if (data.scripts) {
          scriptMap.set(data.scripts);
        }
        if (data.metadata) {
          sessionMetadata.set(data.metadata);
        }
        sessionState.set("readonly");
        suppressNextEditorPersist = true;
        isEditorOpen.set(false);
        view = "console";
        return;
      }
    } catch (e) {
      console.error("Failed to check session status:", e);
    }
    view = "not-found";
  }

  function connectWebSocket(id: string, sessionType: string) {
    sessionId = id;
    activeSessionType = sessionType;
    const url = new URL(window.location.href);
    url.searchParams.set("session", id);
    window.history.pushState({}, "", url);
    view = "console";
    const wsScheme = window.location.protocol === "https:" ? "wss://" : "ws://";
    const wsUrl = `${wsScheme}${window.location.host}/ws/browser?session=${id}&type=${sessionType}`;
    socket = new WebSocket(wsUrl);
  }

  function handleMouseDown(e: MouseEvent) {
    e.preventDefault();
    resizing = true;

    const handleMouseMove = (e: MouseEvent) => {
      const editorWidth = window.innerWidth - e.clientX;
      if (editorWidth > 200 && editorWidth < window.innerWidth - 200) {
        if (editorPanel) editorPanel.style.width = `${editorWidth}px`;
        if (consolePanel) consolePanel.style.width = `${e.clientX}px`;
      }
    };

    const handleMouseUp = () => {
      resizing = false;
      if (editorPanel) {
        localStorage.setItem(EDITOR_WIDTH_KEY, editorPanel.style.width);
      }
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      updatePanelWidths();
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  }
</script>

<ScriptViewer />
<main class="flex flex-row h-dvh overflow-hidden relative">
  {#if view === "account"}
    <Account />
  {:else if view === "mcp"}
    <McpSetup />
  {:else if view === "ip-limited"}
    <IPLimited limit={ipLimit} />
  {:else if view === "modal"}
    <Modal on:startsession={(e) => connectWebSocket(e.detail.sessionId, e.detail.sessionType)} on:iplimited={(e) => { ipLimit = e.detail.limit; view = "ip-limited"; }} />
  {:else if view === "loading"}
    <div class="flex items-center justify-center w-full h-full bg-gray-900">
      <span class="text-gray-500 font-mono text-sm">Loading session...</span>
    </div>
  {:else if view === "not-found"}
    <div class="flex flex-col items-center justify-center w-full h-full bg-gray-900 gap-4">
      <span class="text-gray-300 font-mono text-sm">Session history not found.</span>
      <button on:click={() => { view = "modal"; window.history.replaceState({}, "", "/"); }} class="text-indigo-400 hover:text-indigo-300 font-mono text-sm transition-colors">Start a new session</button>
    </div>
  {:else}
    <div bind:this={consolePanel} class="h-full relative">
      <Console bind:socket {readonlyLogs} />
      <button id="editor-toggle-button" on:click={() => isEditorOpen.update(open => !open)} title="Toggle Editor (Ctrl+.)">
        {#if $isEditorOpen}
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
            <path fill-rule="evenodd" d="M10.293 15.707a1 1 0 010-1.414L14.586 10l-4.293-4.293a1 1 0 111.414-1.414l5 5a1 1 0 010 1.414l-5 5a1 1 0 01-1.414 0z" clip-rule="evenodd" />
            <path fill-rule="evenodd" d="M4.293 15.707a1 1 0 010-1.414L8.586 10 4.293 5.707a1 1 0 011.414-1.414l5 5a1 1 0 010 1.414l-5 5a1 1 0 01-1.414 0z" clip-rule="evenodd" />
          </svg>
        {:else}
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
            <path fill-rule="evenodd" d="M9.707 4.293a1 1 0 010 1.414L5.414 10l4.293 4.293a1 1 0 01-1.414 1.414l-5-5a1 1 0 010-1.414l5-5a1 1 0 011.414 0z" clip-rule="evenodd" />
            <path fill-rule="evenodd" d="M15.707 4.293a1 1 0 010 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414l-5-5a1 1 0 010-1.414l5-5a1 1 0 011.414 0z" clip-rule="evenodd" />
          </svg>
          <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
            <path fill-rule="evenodd" d="M4 3a2 2 0 00-2 2v10a2 2 0 002 2h12a2 2 0 002-2V5a2 2 0 00-2-2H4zm3 2h6v1H7V5zm0 2h6v1H7V7zm0 2h6v1H7V9zm-1 3a1 1 0 011-1h4a1 1 0 110 2H7a1 1 0 01-1-1z" clip-rule="evenodd" />
          </svg>
        {/if}
      </button>
    </div>
    {#if $isEditorOpen}
      <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
      <div id="resizer" class="hidden md:block" on:mousedown={handleMouseDown} role="separator" aria-orientation="vertical"></div>
      <div bind:this={editorPanel} class="h-full absolute inset-0 z-30 md:relative md:inset-auto md:z-auto">
        <Editor {socket} sessionId={sessionId ?? ""} sessionType={activeSessionType ?? ""} />
      </div>
    {/if}
  {/if}
</main>
