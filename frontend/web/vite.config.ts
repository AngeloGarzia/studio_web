import { defineConfig, loadEnv } from "vite";
import { buildCsp } from "./csp";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "VITE_");
  return {
  plugins: [
    react(),
    {
      name: "sdg-csp",
      apply: "build",
      transformIndexHtml: () => [
        { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: buildCsp(env.VITE_API_URL, env.VITE_STORAGE_ORIGIN) }, injectTo: "head-prepend" }
      ]
    }
  ],
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4000",
        changeOrigin: true
      },
      "/sitemap.xml": {
        target: "http://127.0.0.1:4000",
        changeOrigin: true
      },
      "/robots.txt": {
        target: "http://127.0.0.1:4000",
        changeOrigin: true
      },
      "/socket.io": {
        target: "http://127.0.0.1:4000",
        changeOrigin: true,
        ws: true
      }
    }
  }
  };
});
