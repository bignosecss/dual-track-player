import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  base: "/dual-track-player/",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
})
