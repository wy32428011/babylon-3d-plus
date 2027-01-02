import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const workspaceRoot = path.dirname(fileURLToPath(import.meta.url));

/** 独立构建零侵入 UE5 Pixel Streaming 2 壳页至 dist-ue5-player/，与 Editor/Viewer 构建完全隔离。 */
export default defineConfig({
  root: path.join(workspaceRoot, 'src', 'ue5-player'),
  base: './',
  cacheDir: process.env.VITE_CACHE_DIR || path.join(workspaceRoot, 'node_modules', '.vite-ue5-player'),
  plugins: [react()],
  build: {
    outDir: path.join(workspaceRoot, 'dist-ue5-player'),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/ue5-player.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/ue5-player.[ext]',
      },
    },
  },
});
