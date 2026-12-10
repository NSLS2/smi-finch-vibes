import path from 'path';
import { resolve } from 'node:path';
import fs from 'node:fs';

import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import dts from 'vite-plugin-dts';
import tsConfigPaths from 'vite-tsconfig-paths';
import * as packageJson from './package.json';
/// <reference types="vitest" />

const externalPackages = [
    ...Object.keys(packageJson.peerDependencies),
    ...Object.keys(packageJson.dependencies),
];

// https://vitejs.dev/config/
export default defineConfig(({ mode, command }) => {
    const env = loadEnv(mode, process.cwd(), '');

    const qserverRest = env.VITE_QSERVER_REST?.trim() || 'http://localhost:60610';
    const qserverWs = env.VITE_QSERVER_WS?.trim() || 'ws://localhost:8001/api/v1/qs-console-socket';
    const cameraWs = env.VITE_CAMERA_WS?.trim() || 'ws://localhost:8001/api/v1/camera-socket';
    const tiffWs = env.VITE_TIFF_WS?.trim() || 'ws://localhost:8002/tiff-socket';
    const tiledTarget = env.VITE_TILED_TARGET?.trim() || 'http://localhost:8000';
    const httpsConfig =
        command === 'serve' && env.VITE_HTTPS_CERT && env.VITE_HTTPS_KEY
            ? {
                  cert: fs.readFileSync(env.VITE_HTTPS_CERT.trim()),
                  key: fs.readFileSync(env.VITE_HTTPS_KEY.trim()),
              }
            : undefined;

    return {
        define: {
            'import.meta.env.VITE_QSERVER_REST': JSON.stringify(qserverRest),
            'import.meta.env.VITE_QSERVER_WS': JSON.stringify(qserverWs),
            'import.meta.env.VITE_CAMERA_WS': JSON.stringify(cameraWs),
        },
        plugins: [
            react(),
            tsConfigPaths(),
            dts({
                include: ['src/', 'src/vite-env.d.ts'],
            }),
        ],
        resolve: {
            alias: {
                '@': path.resolve(__dirname, './src'),
            },
        },
        server: {
            host: '127.0.0.1',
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
            // ESM only. UMD cannot preserve module boundaries, and its script-tag
            // path was already broken (rollup was guessing globals for every external).
            lib: {
                entry: resolve('src', 'index.ts'),
                formats: ['es'],
                cssFileName: 'finch',
            },
            rollupOptions: {
                // Keep every declared dependency out of the bundle. Inlining them shipped
                // all of plotly.js (and friends) to consumers that never imported a plot.
                // CSS stays bundled so consumers still get a single finch.css.
                external: (id) => {
                    if (id.startsWith('.') || path.isAbsolute(id) || id.endsWith('.css'))
                        return false;
                    return externalPackages.some((dep) => id === dep || id.startsWith(`${dep}/`));
                },
                output: {
                    // One output file per source module, so a consumer importing Paper
                    // never walks the edge into PlotlyScatter -> react-plotly.js.
                    preserveModules: true,
                    preserveModulesRoot: 'src',
                    entryFileNames: '[name].js',
                },
            },
        },
        test: {
            environment: 'jsdom',
            setupFiles: ['./src/testing/setup.ts'],
            globals: true,
        },
    };
});
