import type { Transport } from "codemirror-languageserver";
import { Prec, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { lintGutter } from "@codemirror/lint";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { get, writable } from "svelte/store";
import { sessionMetadata, sessionState } from "../stores";
import "./lsp.css";

interface LspSettings {
  hover: boolean;
  completionDocs: boolean;
  diagnostics: boolean;
}

const SETTINGS_KEY = "glua-lsp-settings";
const DEFAULT_SETTINGS: LspSettings = { hover: true, completionDocs: true, diagnostics: true };

function loadSettings(): LspSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY) ?? "{}";
    const saved = JSON.parse(raw);

    return { ...DEFAULT_SETTINGS, ...saved };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export const lspSettings = writable<LspSettings>(loadSettings());
export const lspExtensions = writable<Extension[]>([]);
export const lspActive = writable(false);

let connecting = false;
let connected = false;
let failures = 0;
let languageServerExtensions: Extension[] | null = null;
let sessionEnded = false;

const DEFAULT_ROOT = "/home/steam/gmodserver/glua-dev-workspace";

const handshakeTimeout = 4_000;
const maxBootProbes = 10;

const retryBaseDelay = 1_000;
const retryMaxExponent = 5;
const retryMaxDelay = 30_000;

sessionState.subscribe((state) => {
  if (state === "closed" || state === "readonly") sessionEnded = true;
});

class SocketTransport implements Transport {
  constructor(private readonly ws: WebSocket) {}

  send(message: string): void {
    this.ws.send(message);
  }

  onMessage(cb: (message: string) => void): void {
    this.ws.addEventListener("message", (e) => cb(String(e.data)));
  }

  onClose(cb: () => void): void {
    this.ws.addEventListener("close", cb);
  }

  onError(cb: (error: Error) => void): void {
    this.ws.addEventListener("error", () => cb(new Error("LSP socket error")));
  }

  close(): void {
    this.ws.close();
  }
}

// sanitize the tooltips that the LSP package renders
marked.use({ hooks: { postprocess: (html) => DOMPurify.sanitize(html) } });

function workspaceRoot(): string {
  const devRoot = import.meta.env.VITE_LSP_ROOT;
  if (devRoot) return devRoot;

  return get(sessionMetadata)?.lspWorkspacePath ?? DEFAULT_ROOT;
}

function lspUrl(sessionId: string, sessionType: string): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";

  return `${proto}://${location.host}/ws/lsp?session=${sessionId}&type=${sessionType}`;
}

export function startLspIfAvailable(sessionId: string, sessionType: string): void {
  if (connecting || connected) return;
  connecting = true;

  const rootUri = `file://${workspaceRoot()}`;

  const ws = new WebSocket(lspUrl(sessionId, sessionType));
  const handshake = setTimeout(() => ws.close(), handshakeTimeout);
  let handshakeSucceeded = false;

  ws.onopen = () => {
    handshakeSucceeded = true;
    connected = true;
    failures = 0;

    clearTimeout(handshake);
    lspActive.set(true);
    makeTooltipLinksOpenInNewTab();

    connectLanguageServer(ws, rootUri);
  };

  ws.onclose = () => {
    clearTimeout(handshake);
    connected = false;
    connecting = false;

    if (handshakeSucceeded) lspActive.set(false);
    if (sessionEnded) return;

    failures++;
    if (failures > maxBootProbes) {
      console.info("LSP unavailable — running without editor language features");
      return;
    }

    console.debug(`LSP attempt ${failures}/${maxBootProbes} failed, retrying`);
    scheduleReconnect(sessionId, sessionType);
  };
}

function scheduleReconnect(sessionId: string, sessionType: string): void {
  const exponent = Math.min(failures, retryMaxExponent);
  const delay = Math.min(retryBaseDelay * 2 ** exponent, retryMaxDelay);

  setTimeout(() => startLspIfAvailable(sessionId, sessionType), delay);
}

function connectLanguageServer(ws: WebSocket, rootUri: string): void {
  import("codemirror-languageserver")
    .then(({ languageServerWithTransport }) => {
      languageServerExtensions = [
        ...languageServerWithTransport({
          transport: new SocketTransport(ws),
          rootUri,
          documentUri: `${rootUri}/buffer.lua`,
          languageId: "lua",
          workspaceFolders: [{ uri: rootUri, name: "workspace" }],
        }),

        // renders left of the line numbers
        Prec.high(lintGutter()),
      ];

      publish();
    })
    .catch((e) => {
      console.error("LSP client failed to load:", e);
      ws.close();
    });
}

function disabledFeaturesTheme(settings: LspSettings): Extension {
  const rules: Record<string, Record<string, string>> = {};

  if (!settings.hover) {
    rules[".cm-tooltip-hover"] = { display: "none" };
  }

  if (!settings.completionDocs) {
    rules[".cm-completionInfo"] = { display: "none" };
  }

  if (!settings.diagnostics) {
    rules[".cm-lintRange, .cm-lintRange-info, .cm-lintRange-warning, .cm-lintRange-error"] = {
      backgroundImage: "none",
    };

    rules[".cm-gutter-lint"] = { display: "none" };
  }

  return EditorView.theme(rules);
}

function publish(): void {
  if (!languageServerExtensions) return;

  lspExtensions.set([...languageServerExtensions, disabledFeaturesTheme(loadSettings())]);
}

lspSettings.subscribe((settings) => {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  publish();
});

let tooltipLinksWired = false;

function makeTooltipLinksOpenInNewTab(): void {
  if (tooltipLinksWired) return;
  tooltipLinksWired = true;

  document.addEventListener("click", (e) => {
    // the click target isn't always an Element
    if (!(e.target instanceof Element)) return;

    const anchor = e.target.closest("a[href]");
    const href = anchor?.getAttribute("href");
    if (!href || !anchor?.closest(".cm-tooltip")) return;

    e.preventDefault();
    window.open(href, "_blank", "noopener");
  }, true);
}
