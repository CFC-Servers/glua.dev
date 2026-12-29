#!/usr/bin/env node
// Warns active sessions that a deploy is incoming, waits, then deploys.
// Usage: npm run deploy-prod

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const GRACE_SECONDS = 15;
const ALERT_MESSAGE = `⚠️ We're pushing an update in ${GRACE_SECONDS}s. Your session will be closed, sorry about that 🥀 You'll still be able to view its logs afterward, and you can start a new session anytime!`;

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", env: process.env });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${code}`));
    });
    child.on("error", reject);
  });
}

console.log(`[deploy-prod] building frontend…`);
await run("npm", ["run", "build"]);

console.log(`[deploy-prod] broadcasting heads-up to active sessions…`);
try {
  await run("node", [join(__dirname, "prod-alert.mjs"), ALERT_MESSAGE]);
} catch (e) {
  console.warn(`[deploy-prod] alert failed (${e.message}), continuing anyway`);
}

console.log(`[deploy-prod] waiting ${GRACE_SECONDS}s so users can read the message…`);
await new Promise((r) => setTimeout(r, GRACE_SECONDS * 1000));

console.log(`[deploy-prod] running wrangler deploy`);
await run("npx", ["wrangler", "deploy"]);

// The MCP worker calls RPC methods on the main one, so it deploys second
console.log(`[deploy-prod] deploying the MCP worker`);
await run("npm", ["run", "deploy:mcp"]);
