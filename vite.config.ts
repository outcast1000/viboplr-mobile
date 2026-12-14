import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// Content-Security-Policy for the plugin worker runtime's own script (as on
// the desktop): the dev-server half of src-tauri/src/plugin_worker.rs, read
// from the same file. Release builds get it from `on_web_resource_request`.
const PLUGIN_WORKER_CSP = readFileSync(
  new URL("./src-tauri/plugin-worker-csp.txt", import.meta.url),
  "utf8",
).trim();

/** @returns {import("vite").Plugin} */
function pluginWorkerCsp() {
  return {
    name: "viboplr:plugin-worker-csp",
    configureServer(server: { middlewares: { use: (f: (req: { url?: string }, res: { setHeader: (k: string, v: string) => void }, next: () => void) => void) => void } }) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith("/src/pluginWorker/runtime.ts")) {
          res.setHeader("Content-Security-Policy", PLUGIN_WORKER_CSP);
        }
        next();
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), pluginWorkerCsp()],
  worker: {
    rollupOptions: {
      // plugin_worker.rs matches `/assets/plugin-worker-*.js` to attach the CSP.
      output: {
        entryFileNames: "assets/plugin-worker-[hash].js",
        chunkFileNames: "assets/plugin-worker-chunk-[hash].js",
      },
    },
  },
  test: {
    exclude: ["node_modules/**", ".claude/**"],
  },
  // Tauri: keep Rust errors visible, fixed port, and (for `tauri android dev`)
  // listen on the address the device can reach.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
}));
