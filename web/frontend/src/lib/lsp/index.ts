import type { LanguageServerClient, Transport } from "codemirror-languageserver";
import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  completionKeymap,
  selectedCompletion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView, hoverTooltip, keymap, tooltips } from "@codemirror/view";
import { linter, lintGutter, setDiagnosticsEffect, type Diagnostic } from "@codemirror/lint";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { get, writable } from "svelte/store";
import { sessionMetadata, sessionState } from "../stores";
import { completionResult, completionTrigger, lspPosition } from "./completion";
import { completionDocs, openDocsReference, scrollDocs, type CompletionDocs } from "./completion-docs";
import { blankLiterals, readableMessage } from "./diagnostics";
import { layoutDocumentation, realmBadge, renderInlineCode } from "./documentation";
import { placeDocsCard } from "./placement";
import { disabledFeatureRules, type LspSettings } from "./settings";
import "./lsp.css";

type LanguageServerPluginSpec = typeof import("codemirror-languageserver").languageServerPlugin;
type LspCompletionItem = Parameters<LanguageServerClient["completionItemResolve"]>[0];
type LspDocumentation = LspCompletionItem["documentation"];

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
const stableConnectionMs = 30_000;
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

marked.use({
  // sanitize the tooltips that the LSP package renders
  hooks: { postprocess: (html) => DOMPurify.sanitize(html) },

  // every image in the definitions is a realm icon
  renderer: { image: ({ text }) => realmBadge(text) },

  // the definitions indent ordinary prose with tabs
  tokenizer: { code: () => undefined },
});

function workspaceRoot(): string {
  const devRoot = import.meta.env.DEV && import.meta.env.VITE_LSP_ROOT;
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
  let openedAt: number | undefined;

  ws.onopen = () => {
    openedAt = Date.now();
    connected = true;

    clearTimeout(handshake);
    lspActive.set(true);
    makeTooltipLinksOpenInNewTab();

    connectLanguageServer(ws, rootUri);
  };

  ws.onclose = (event) => {
    clearTimeout(handshake);
    connected = false;
    connecting = false;

    if (openedAt !== undefined) {
      languageServerExtensions = null;
      lspExtensions.set([]);
      lspActive.set(false);

      if (Date.now() - openedAt >= stableConnectionMs) failures = 0;
    }

    if (sessionEnded) return;
    if (event.code === 1009) {
      console.info("LSP disabled because a message exceeded the size limit");
      return;
    }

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
    .then(({ languageServerWithTransport, languageServerPlugin }) => {
      if (ws.readyState !== WebSocket.OPEN) return;

      // the package version is pinned because this drops its hover and completion sources by position
      const [serverPlugin, , , ...otherFeatures] = languageServerWithTransport({
        transport: new SocketTransport(ws),
        rootUri,
        documentUri: `${rootUri}/buffer.lua`,
        languageId: "lua",
        workspaceFolders: [{ uri: rootUri, name: "workspace" }],
      });

      const docs = completionDocs();

      languageServerExtensions = [
        serverPlugin,
        gluaHover(languageServerPlugin),
        Prec.highest(keymap.of([
          { key: "Enter", run: dismissFinishedCompletion },
          { key: "Tab", run: acceptCompletion },
          { key: "Alt-ArrowDown", run: scrollDocs(1) },
          { key: "Alt-ArrowUp", run: scrollDocs(-1) },
          { key: "Alt-Enter", run: openDocsReference },
          ...completionKeymap,
        ])),
        autocompletion({
          defaultKeymap: false,
          override: [(context) => requestCompletion(context, languageServerPlugin, docs)],
          positionInfo: (view, list, _option, _info, space) => {
            const line = view.coordsAtPos(view.state.selection.main.head) ?? list;
            return { style: placeDocsCard({ list, line, space }) };
          },
        }),

        docs.extension,

        // popups leave the footer buttons uncovered
        tooltips({
          tooltipSpace: ({ dom }) => ({
            left: 0,
            top: 0,
            right: document.documentElement.clientWidth,
            bottom: dom.getBoundingClientRect().bottom,
          }),
        }),

        ...otherFeatures,

        linter(null),
        readableDiagnostics,

        // renders left of the line numbers
        Prec.high(lintGutter({ markerFilter: withoutHints })),
      ];

      publish();
    })
    .catch((e) => {
      console.error("LSP client failed to load:", e);
      ws.close();
    });
}

function gluaHover(serverPlugin: LanguageServerPluginSpec): Extension {
  return hoverTooltip(async (view, pos) => {
    if (!get(lspSettings).hover) return null;

    const plugin = view.plugin(serverPlugin);
    const tooltip = await plugin?.requestHoverTooltip(view, lspPosition(view.state.doc, pos));
    if (!tooltip) return null;

    layoutDocumentation(tooltip.create(view).dom);

    return tooltip;
  });
}

function dismissFinishedCompletion(view: EditorView): boolean {
  const { head } = view.state.selection.main;
  const lineStart = view.state.doc.lineAt(head).from;
  const typedWord = /\w*$/.exec(view.state.sliceDoc(lineStart, head))?.[0];

  if (selectedCompletion(view.state)?.label === typedWord) closeCompletion(view);

  return false;
}

function withoutHints(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return diagnostics.filter(({ severity }) => severity === "error" || severity === "warning");
}

const readableDiagnostics = EditorState.transactionFilter.of((transaction) => {
  const diagnostics = transaction.effects.flatMap((effect) => (effect.is(setDiagnosticsEffect) ? effect.value : []));
  if (diagnostics.length === 0) return transaction;

  const code = blankLiterals(transaction.startState.doc.toString());

  const readable = diagnostics.map((diagnostic) => {
    const message = readableMessage(diagnostic, code);
    return { ...diagnostic, message, renderMessage: () => renderInlineCode(message) };
  });

  return [transaction, { effects: setDiagnosticsEffect.of(readable) }];
});

async function requestCompletion(
  context: CompletionContext,
  serverPlugin: LanguageServerPluginSpec,
  docs: CompletionDocs,
): Promise<CompletionResult | null> {
  const plugin = context.view?.plugin(serverPlugin);
  const provider = plugin?.client.capabilities?.completionProvider;
  if (!plugin?.client.ready || !provider) return null;

  const trigger = completionTrigger(context, provider.triggerCharacters);
  if (!trigger) return null;

  const response = await plugin.client.textDocumentCompletion({
    textDocument: { uri: plugin.documentUri },
    position: lspPosition(context.state.doc, context.pos),
    context: trigger,
  });

  return completionResult(context, response, (completion, overloads) => {
    if (!get(lspSettings).completionDocs) return;
    docs.attach(completion, () => fetchDocumentation(plugin.client, overloads));
  });
}

async function fetchDocumentation(client: LanguageServerClient, overloads: LspCompletionItem[]): Promise<Node | null> {
  const documentation = await Promise.all(overloads.map((item) => resolveDocumentation(client, item)));
  const fromWiki = documentation.find((entry) => JSON.stringify(entry)?.includes("[View wiki]"));
  const isDeprecated = overloads.every(({ deprecated }) => deprecated);

  return renderDocumentation(fromWiki ?? documentation.find(Boolean), isDeprecated);
}

async function resolveDocumentation(client: LanguageServerClient, item: LspCompletionItem): Promise<LspDocumentation> {
  if (item.documentation || !client.capabilities.completionProvider?.resolveProvider) return item.documentation;

  const resolved = await client.completionItemResolve(item);

  return resolved.documentation;
}

async function renderDocumentation(documentation: LspDocumentation, deprecated: boolean): Promise<Node | null> {
  if (!documentation) return null;

  const dom = document.createElement("div");
  dom.classList.add("documentation");

  if (typeof documentation === "string") {
    dom.textContent = documentation;
  } else if (documentation.kind === "markdown") {
    dom.innerHTML = await marked.parse(documentation.value);
    layoutDocumentation(dom, { deprecated });
  } else {
    dom.textContent = documentation.value;
  }

  return dom;
}

function publish(): void {
  if (!languageServerExtensions) return;

  const settingsTheme = EditorView.theme(disabledFeatureRules(loadSettings()));

  lspExtensions.set([...languageServerExtensions, settingsTheme]);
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
