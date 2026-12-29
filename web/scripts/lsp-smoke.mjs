import { readFileSync } from "node:fs";
import os from "node:os";
import WebSocket from "ws";

const URI = process.env.LSP_WS || "ws://localhost:8890";
const rootUri = `file://${process.env.LSP_ROOT || `${os.homedir()}/tmp/glua-lsp-spike/workspace`}`;

const timeoutMs = 60_000;
const retryDelayMs = 1_000;
const methodCompletionKind = 2;
const functionCompletionKind = 3;

const apiUri = `${rootUri}/api.lua`;
const apiLines = ["local ent = Entity(1)", "local ply = player.GetByID(1)", "ply:SteamID6"];
const hoverPosition = { line: 0, character: apiLines[0].indexOf("Entity") + 1 };
const completionPosition = { line: 2, character: apiLines[2].length };

const welcomeUri = `${rootUri}/welcome.lua`;
const editorSource = readFileSync(new URL("../frontend/src/components/Editor.svelte", import.meta.url), "utf8");
const welcomeScript = /const DEFAULT_CONTENT = `([^`]+)`/.exec(editorSource)?.[1];
if (!welcomeScript) throw new Error("DEFAULT_CONTENT not found in Editor.svelte");

const welcomeText = `/* block\ncomment */\n${welcomeScript}\nlocal unusedCanary = 1\n`;
const expectedDiagnostics = "unused-local";

const ws = new WebSocket(URI);
const pending = new Map();
let nextId = 1;
let welcomeDiagnostics = null;
let lastFailure = "the language server did not initialize";

function fail(reason) {
  console.error(`smoke test failed: ${reason}`);
  process.exit(1);
}

function request(method, params) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  });
}

function notify(method, params) {
  ws.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
}

function openDocument(uri, text) {
  notify("textDocument/didOpen", { textDocument: { uri, languageId: "lua", version: 1, text } });
}

async function findFailure() {
  const completion = await request("textDocument/completion", {
    textDocument: { uri: apiUri },
    position: completionPosition,
  });

  const items = completion?.items ?? completion ?? [];
  const steamId = items.find(
    ({ label, kind }) =>
      /^SteamID64\b/.test(label) && (kind === methodCompletionKind || kind === functionCompletionKind),
  );
  if (!steamId) return `no Player:SteamID64 method among ${items.length} completions`;

  const hover = await request("textDocument/hover", { textDocument: { uri: apiUri }, position: hoverPosition });
  const docs = hover?.contents?.value ?? "";
  if (!docs.includes("Returns the entity with the matching") || !docs.includes("gmodwiki.com/Global.Entity")) {
    return `no Entity docs in hover: ${JSON.stringify(hover)}`;
  }

  const codes = welcomeDiagnostics?.map(({ code }) => code).join(", ");
  if (codes !== expectedDiagnostics) {
    return `expected only ${expectedDiagnostics} on the welcome script, got: ${JSON.stringify(welcomeDiagnostics)}`;
  }

  return null;
}

async function runSmokeTest() {
  const init = await request("initialize", {
    processId: null,
    rootUri,
    capabilities: {},
    workspaceFolders: [{ uri: rootUri, name: "workspace" }],
  });
  console.log("initialized:", init.serverInfo?.name, init.serverInfo?.version);

  notify("initialized", {});
  openDocument(apiUri, `${apiLines.join("\n")}\n`);
  openDocument(welcomeUri, welcomeText);

  while (lastFailure) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    lastFailure = await findFailure();
  }

  console.log("smoke test passed: Player completion, Entity hover docs and welcome script diagnostics");
  process.exit(0);
}

setTimeout(() => fail(`timed out, ${lastFailure}`), timeoutMs);

ws.on("message", (data) => {
  const message = JSON.parse(String(data));

  if (message.method === "textDocument/publishDiagnostics" && message.params.uri === welcomeUri) {
    welcomeDiagnostics = message.params.diagnostics;
  }

  const waiting = message.method === undefined && pending.get(message.id);
  if (!waiting) return;

  pending.delete(message.id);
  if (message.error) waiting.reject(new Error(`${message.error.code}: ${message.error.message}`));
  else waiting.resolve(message.result);
});

ws.on("open", () => runSmokeTest().catch((error) => fail(error.message)));
ws.on("error", (error) => fail(error.message));
ws.on("close", () => fail("the language server closed the connection"));
