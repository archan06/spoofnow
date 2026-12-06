import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  optimizeDeps: { exclude: ["maplibre-gl"] }, // its worker is loaded by a URL relative to the module; pre-bundling breaks that
  server: { proxy: { "/api": { target: "http://127.0.0.1:8765", ws: true } } },
})
