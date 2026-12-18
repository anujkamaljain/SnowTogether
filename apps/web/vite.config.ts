import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

/** The repo-root .env (see .env.example) configures both the API and the web app. */
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig(({ mode }) => {
  // Real environment variables win over .env values.
  const env = { ...loadEnv(mode, repoRoot, 'SNOW_'), ...process.env };
  const apiTarget = env.SNOW_API_TARGET ?? `http://localhost:${env.SNOW_API_PORT ?? 8787}`;

  /**
   * In local development the browser talks to the Vite server only:
   *   /api/*  → local API server (HTTP routes, same handlers as Lambda)
   *   /ws     → local API server (WebSocket, same handlers as API Gateway)
   * `host: true` exposes the dev server on your LAN so you can play from a phone.
   */
  const proxy = {
    '/api': {
      target: apiTarget,
      changeOrigin: true,
      rewrite: (p: string) => p.replace(/^\/api/, ''),
    },
    '/ws': {
      target: apiTarget.replace(/^http/, 'ws'),
      ws: true,
      changeOrigin: true,
      rewrite: (p: string) => p.replace(/^\/ws/, ''),
    },
  };

  return {
    envDir: repoRoot,
    plugins: [react()],
    server: { host: true, port: 5173, strictPort: true, proxy },
    preview: { host: true, port: 4173, proxy },
    build: {
      target: 'es2022',
      sourcemap: false,
      chunkSizeWarningLimit: 2000,
      assetsInlineLimit: 2048,
      rollupOptions: {
        output: {
          // Engine and UI libraries change far less often than the game: separate
          // chunks download in parallel and stay cached across game updates.
          manualChunks(id: string) {
            if (/[\\/]node_modules[\\/](three|postprocessing)[\\/]/.test(id)) return 'engine';
            if (/[\\/]node_modules[\\/](react|react-dom|scheduler|zustand|zod)[\\/]/.test(id)) return 'vendor';
            return undefined;
          },
        },
      },
    },
  };
});
