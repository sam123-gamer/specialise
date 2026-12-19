import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist", emptyOutDir: true, target: "es2024",
    assetsInlineLimit: 0, // The page's protection only allows fonts and scripts from files.
    chunkSizeWarningLimit: 800,
  },
});
