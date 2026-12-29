import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const defsDir = process.env.GLUA_DEFS_DIR || `${os.homedir()}/tmp/glua-lsp-spike/defs`;
const libraryDir = path.join(defsDir, "library");
const outFile = new URL("../frontend/src/lib/glua-builtins.generated.ts", import.meta.url);

const luaStandardLibrary = new Set([
  "_G",
  "assert",
  "collectgarbage",
  "dofile",
  "error",
  "getfenv",
  "getmetatable",
  "ipairs",
  "load",
  "loadfile",
  "loadstring",
  "module",
  "next",
  "pairs",
  "pcall",
  "print",
  "rawequal",
  "rawget",
  "rawset",
  "require",
  "select",
  "setfenv",
  "setmetatable",
  "tonumber",
  "tostring",
  "type",
  "unpack",
  "xpcall",
  "coroutine",
  "table",
  "io",
  "os",
  "string",
  "math",
  "debug",
  "package",
]);

const libraries = [];
const globals = new Set();

for (const file of readdirSync(libraryDir)) {
  if (!file.endsWith(".lua")) continue;

  const name = file.replace(/\.lua$/, "");
  const source = readFileSync(path.join(libraryDir, file), "utf8");

  if (name !== "global" && name !== "_globals" && !luaStandardLibrary.has(name)) {
    if (new RegExp(`^function ${name}\\.`, "m").test(source)) libraries.push(name);
  }

  for (const match of source.matchAll(/^function _G\.(\w+)\(/gm)) globals.add(match[1]);
  for (const match of source.matchAll(/^([A-Z_][A-Z0-9_]*) = nil$/gm)) globals.add(match[1]);
}

const formatArray = (name, values) =>
  `export const ${name} = [\n${values
    .sort()
    .map((value) => `  "${value}",`)
    .join("\n")}\n];\n`;

writeFileSync(
  outFile,
  `${formatArray("gluaLibraryNames", libraries)}\n${formatArray("gluaGlobalNames", [...globals])}`,
);

console.log(`generated ${libraries.length} library names, ${globals.size} globals -> ${outFile.pathname}`);
