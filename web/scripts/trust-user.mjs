#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const username = process.argv[2] ?? "";
if (!/^[\w-]+$/.test(username)) {
  console.error("Usage: pnpm run trust-user <github username>");
  process.exit(1);
}

const sql = `UPDATE users SET plan = 'trusted' WHERE github_login = '${username}' COLLATE NOCASE RETURNING github_login`;
const target = ["glua-accounts", "--remote", "-c", "wrangler.mcp.jsonc"];

const { status, stdout } = spawnSync(
  "pnpm",
  ["exec", "wrangler", "d1", "execute", ...target, "--json", "--command", sql],
  { encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] },
);

if (status !== 0) {
  console.error(stdout);
  process.exit(1);
}

const [{ results }] = JSON.parse(stdout);
if (results.length === 0) {
  console.error(`No account for ${username}, accounts are created on first sign-in at https://glua.dev/account`);
  process.exit(1);
}

console.log(`${results[0].github_login} is now on the trusted plan`);
