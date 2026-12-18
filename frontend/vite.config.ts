import path from "path";
import { resolve } from "node:path";
import fs from "node:fs";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import dts from "vite-plugin-dts";
import tsConfigPaths from "vite-tsconfig-paths";
import * as packageJson from "./package.json";
import tiledBrowserAuth from "./vite/tiledBrowserAuth";
/// <reference types="vitest" />


// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');

  const qserverRest = env.VITE_QSERVER_REST?.trim() || 'http://localhost:60610';
  const qserverWs = env.VITE_QSERVER_WS?.trim() || 'ws://localhost:8001/api/v1/qs-console-socket';
  const cameraWs = env.VITE_CAMERA_WS?.trim() || 'ws://localhost:8001/api/v1/camera-socket';
  const tiffWs = env.VITE_TIFF_WS?.trim() || 'ws://localhost:8002/tiff-socket';
  const tiledTarget = env.VITE_TILED_TARGET?.trim() || 'https://tiled.nsls2.bnl.gov';

  const httpsConfig = env.VITE_HTTPS_CERT && env.VITE_HTTPS_KEY ? {
    cert: fs.readFileSync(env.VITE_HTTPS_CERT.trim()),
    key: fs.readFileSync(env.VITE_HTTPS_KEY.trim()),
  } : undefined;

  return {
    legacy: {
      inconsistentCjsInterop: true,
    },
    define: {
      'import.meta.env.VITE_QSERVER_REST': JSON.stringify(qserverRest),
      'import.meta.env.VITE_QSERVER_WS': JSON.stringify(qserverWs),
      'import.meta.env.VITE_CAMERA_WS': JSON.stringify(cameraWs),
    },
    plugins: [
      tiledBrowserAuth(),
      react(),
      tsConfigPaths(),
      dts({
        include: ['src/', 'src/vite-env.d.ts'],
      }),
    ],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    server: {
      https: httpsConfig,
      proxy: {
        '/api/qserver': {
          target: qserverRest,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/qserver/, ''),
        },
        '/api/qserver/console': {
          target: qserverWs,
          ws: true,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/qserver\/console/, ''),
        },
        '/api/camera': {
          target: cameraWs,
          ws: true,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/camera/, ''),
        },
        '/api/tiff': {
          target: tiffWs,
          ws: true,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/tiff/, ''),
        },
        '/api/tiled': {
          target: tiledTarget,
          changeOrigin: true,
          secure: true,
          rewrite: (path) => path.replace(/^\/api\/tiled/, ''),
        },
      },
    },
    build: {
      lib: {
        entry: resolve('src', 'index.ts'),
        name: 'Finch',
        formats: ['es', 'umd'],
        fileName: (format) => `finch.${format}.js`,
      },
      rollupOptions: {
        external: [...Object.keys(packageJson.peerDependencies)],
      },
    },
    test: {
      environment: 'jsdom',
      // Let Vitest intercept Finch's imports, including react-plotly.js.
      server: { deps: { inline: ['@blueskyproject/finch', '@blueskyproject/tiled'] } },
      setupFiles: ['./src/testing/setup.ts'],
      globals: true,
    },
  };
});
