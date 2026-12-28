import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { nitro } from "nitro/vite";
import { erpApiPlugin } from "./src/server/api/vitePlugin";

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const port = Number(env.PORT || env.VITE_PORT || 8080);
  const host = env.HOST || "0.0.0.0";

  return {
    build: {
      cssTarget: "chrome100",
    },
    server: {
      host,
      port,
    },
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
        "@frontend": fileURLToPath(new URL("./frontend/src", import.meta.url)),
        "@backend": fileURLToPath(new URL("./backend/src", import.meta.url)),
        "@database": fileURLToPath(new URL("./database", import.meta.url)),
        "@shared": fileURLToPath(new URL("./shared", import.meta.url)),
      },
      dedupe: [
        "react",
        "react-dom",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "@tanstack/react-query",
        "@tanstack/query-core",
      ],
    },
    plugins: [
      erpApiPlugin(),
      tailwindcss(),
      tsconfigPaths({ projects: ["./tsconfig.json"] }),
      tanstackStart({
        server: { entry: "server" },
      }),
      ...(command === "build" ? [nitro({ defaultPreset: "node-server", rollupConfig: { external: ["tesseract.js"] }, traceDeps: ["tesseract.js"] })] : []),
      viteReact(),
    ],
  };
});

// Vite configuration updated for mobile shop ERP dashboard

