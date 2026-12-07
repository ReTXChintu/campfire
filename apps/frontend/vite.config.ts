import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// package.json's version is the single source of truth `npm run release` keeps in sync across all
// three apps — baked in as a global constant (see src/vite-env.d.ts) rather than duplicated in a
// VITE_ env var, so there's nothing to remember to update by hand on a release.
const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("./package.json", import.meta.url)), "utf-8")) as {
  version: string;
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    rollupOptions: {
      output: {
        // The libraries go in files of their own, apart from the app's code. A release changes the
        // app's code every time but the libraries rarely, so a returning viewer's browser keeps
        // them cached instead of downloading them again inside a new page bundle: React and
        // friends for every page, LiveKit (watch parties, by far the largest) for the watch page.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\/]node_modules[\/](livekit-client|@livekit)[\/]/.test(id)) return "livekit";
          if (/[\/]node_modules[\/](react|react-dom|react-router|react-router-dom|scheduler|@tanstack)[\/]/.test(id)) return "vendor";
          return undefined;
        },
      },
    },
  },
});
