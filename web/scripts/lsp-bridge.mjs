import { spawn } from "node:child_process";
import os from "node:os";
import { WebSocketServer } from "ws";

const ignoreBrokenPipe = () => {};

const PORT = Number(process.env.LSP_BRIDGE_PORT || 8890);
const BIN = process.env.LSP_BIN || `${os.homedir()}/tmp/glua-lsp-spike/luals/bin/lua-language-server`;
const ROOT = process.env.LSP_ROOT || `${os.homedir()}/tmp/glua-lsp-spike/workspace`;

const wss = new WebSocketServer({ port: PORT });
console.log(`lsp-bridge on ws://localhost:${PORT} -> ${BIN} (root ${ROOT})`);

wss.on("connection", (ws) => {
  const proc = spawn(BIN, process.env.LSP_ARGS ? process.env.LSP_ARGS.split(" ") : [], { cwd: ROOT });
  let buf = Buffer.alloc(0);

  proc.stdin.on("error", ignoreBrokenPipe);
  proc.stdout.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const crlfEnd = buf.indexOf("\r\n\r\n");
      const lfEnd = buf.indexOf("\n\n");
      const idx = crlfEnd >= 0 && (lfEnd < 0 || crlfEnd <= lfEnd) ? crlfEnd : lfEnd;
      if (idx < 0) break;

      const sepLen = idx === crlfEnd ? 4 : 2;
      const len = Number(/Content-Length:\s*(\d+)/i.exec(buf.subarray(0, idx).toString())?.[1]);
      if (!len) {
        console.error("lsp-bridge: unparseable frame header, dropping connection");
        proc.kill();
        ws.close();
        return;
      }
      if (buf.length < idx + sepLen + len) break;
      ws.send(buf.subarray(idx + sepLen, idx + sepLen + len).toString());
      buf = buf.subarray(idx + sepLen + len);
    }
  });

  proc.stderr.on("data", (d) => process.stderr.write(`[luals] ${d}`));
  proc.on("exit", (code) => {
    console.log(`lua-language-server exited (${code}), closing socket`);
    ws.close();
  });

  ws.on("message", (data) => {
    const body = Buffer.from(String(data));
    proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    proc.stdin.write(body);
  });

  ws.on("error", (e) => console.error(`socket error: ${e.message}`));
  ws.on("close", () => proc.kill());
});
