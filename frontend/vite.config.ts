import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Listen on all interfaces so the UI is reachable from a Windows browser when the dev server runs in WSL.
    host: true,
    strictPort: false,
    allowedHosts: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:3003", rewrite: (path) => path.replace(/^\/api/, "") },
    },
  },
  build: {
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-router-dom"],
        },
      },
    },
  },
});
