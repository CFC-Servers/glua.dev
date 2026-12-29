import os from "node:os";
import WebSocket from "ws";

const URI = process.env.LSP_WS || "ws://localhost:8890";
const rootUri = `file://${process.env.LSP_ROOT || `${os.homedir()}/tmp/glua-lsp-spike/workspace`}`;
const docUri = `${rootUri}/buffer.lua`;
const text = process.env.LSP_TEXT ?? "local ply = Entity(1)\nply:\n";

function findPos(needle, offset) {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const col = lines[i].indexOf(needle);
    if (col >= 0) return { line: i, character: col + offset };
  }
  return null;
}
const completionPos = findPos("ply:", 4);
const hoverPos = findPos("Entity", 3);

const ws = new WebSocket(URI);
let nextId = 1;
const pending = new Map();
const timer = setTimeout(() => {
  console.error("TIMEOUT");
  process.exit(1);
}, 45000);

const req = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  });
const notify = (method, params) => ws.send(JSON.stringify({ jsonrpc: "2.0", method, params }));

ws.on("message", (data) => {
  const msg = JSON.parse(String(data));
  if (msg.id !== undefined && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(`${msg.error.code}: ${msg.error.message}`));
    else resolve(msg);
  } else if (msg.method === "textDocument/publishDiagnostics" && msg.params.uri === docUri) {
    console.log(
      "diagnostics:",
      msg.params.diagnostics
        .map((d) => `[${d.range.start.line}:${d.range.start.character}] ${d.message}`)
        .join(" | ") || "(none yet)",
    );
  }
});

ws.on("open", async () => {
  try {
    const init = await req("initialize", {
      processId: null,
      rootUri,
      capabilities: {},
      workspaceFolders: [{ uri: rootUri, name: "workspace" }],
    });
    console.log("initialized:", init.result?.serverInfo?.name, init.result?.serverInfo?.version);
    notify("initialized", {});
    notify("textDocument/didOpen", { textDocument: { uri: docUri, languageId: "lua", version: 1, text } });

    for (const waitMs of [3000, 10000]) {
      await new Promise((r) => setTimeout(r, waitMs));

      if (completionPos) {
        const comp = await req("textDocument/completion", { textDocument: { uri: docUri }, position: completionPos });
        const items = Array.isArray(comp.result) ? comp.result : (comp.result?.items ?? []);
        console.log(`\ncompletion after ${waitMs}ms: ${items.length} items`);
        for (const item of items.slice(0, 8)) console.log(`  ${item.label}  ${item.detail ?? ""}`);
      }
      if (hoverPos) {
        const hover = await req("textDocument/hover", { textDocument: { uri: docUri }, position: hoverPos });
        console.log(`hover: ${JSON.stringify(hover.result?.contents?.value ?? hover.result).slice(0, 300)}`);
      }
    }
    clearTimeout(timer);
    ws.close();
    process.exit(0);
  } catch (e) {
    console.error("smoke test failed:", e.message);
    clearTimeout(timer);
    process.exit(1);
  }
});

ws.on("error", (e) => {
  console.error("ws error:", e.message);
  process.exit(1);
});
