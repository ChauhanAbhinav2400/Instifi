import { fileURLToPath, URL } from "node:url";
import { defineConfig, loadEnv, type ConfigEnv } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }: ConfigEnv) => {
  // Vite reads .env for the client bundle but not for this file. Without
  // loadEnv the dev server proxied /api to port 4000 while the API from .env
  // listened on 4100, so every page looked broken and slow.
  const env = loadEnv(mode, process.cwd(), "");
  const read = (name: string) => process.env[name] ?? env[name];

  const target = `http://127.0.0.1:${read("API_PORT") ?? "4000"}`;

  return {
    root,
    plugins: [react()],
    server: {
      // Bind IPv4 explicitly: the default `localhost` can resolve to IPv6 only,
      // so a 127.0.0.1 tab stalls or refuses while the server still looks
      // healthy.
      host: read("WEB_HOST") ?? "127.0.0.1",
      // Fail loudly when the port is taken. Vite's silent port drift breaks the
      // API's CORS origin and leaves the browser pointed at a dead URL.
      port: Number(read("WEB_PORT") ?? 5200),
      strictPort: true,
      proxy: {
        "/api": { target, changeOrigin: true },
        "/mcp": { target, changeOrigin: true },
        "/agent-skill.md": { target, changeOrigin: true },
      },
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      sourcemap: true,
      rollupOptions: {
        output: {
          manualChunks: {
            react: ["react", "react-dom"],
            viem: ["viem"],
          },
        },
      },
    },
  };
});
