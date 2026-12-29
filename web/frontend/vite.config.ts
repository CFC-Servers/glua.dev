import { defineConfig } from "vite"
import { svelte } from "@sveltejs/vite-plugin-svelte"
import tailwindcss from "@tailwindcss/vite"
import { execSync } from "child_process"
import path from "path"

function resolveCommitSha(): string {
  if (process.env.COMMIT_SHA) return process.env.COMMIT_SHA
  try {
    return execSync("git rev-parse --short HEAD").toString().trim()
  } catch {
    return "dev"
  }
}

const commitSha = resolveCommitSha()

// Always-passes test sitekey, pairs with the test secret in ../.dev.vars
const TURNSTILE_TEST_SITEKEY = "1x00000000000000000000AA"

function resolveTurnstileSitekey(mode: string): string {
  const sitekey = process.env.VITE_TURNSTILE_SITEKEY
  if (sitekey) return sitekey
  if (mode === "production") {
    throw new Error("VITE_TURNSTILE_SITEKEY is not set; production builds must not ship the test sitekey")
  }
  return TURNSTILE_TEST_SITEKEY
}

// backend for /api and /ws: wrangler dev by default, or prod with VITE_DEV_UPSTREAM=https://glua.dev
// (needed on Ubuntu 20.04 — workerd requires glibc 2.35)
const upstream = process.env.VITE_DEV_UPSTREAM || "http://localhost:8787"

export default defineConfig(({ mode }) => ({
  plugins: [svelte(), tailwindcss()],
  server: {
    proxy: {
      "/ws/lsp": { target: "ws://localhost:8890", ws: true },
      "/api": { target: upstream, changeOrigin: true },
      "/ws": { target: upstream, ws: true, changeOrigin: true },
    },
  },
  define: {
    __COMMIT_SHA__: JSON.stringify(commitSha),
    __TURNSTILE_SITEKEY__: JSON.stringify(resolveTurnstileSitekey(mode)),
  },
  resolve: {
    alias: {
      "@glua/shared": path.resolve(__dirname, "../shared"),
    },
  },
}))
