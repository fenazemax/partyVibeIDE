import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@partyvibe/shared', '@partyvibe/agent-adapters', '@opencode/client'] })],
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@partyvibe/shared'] })],
  },
  renderer: {
    server: {
      host: '127.0.0.1',
    },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'renderer-content-policy',
        apply: 'build',
        transformIndexHtml: () => [{
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: [
              "default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'none'",
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
              "font-src 'self' https://fonts.gstatic.com",
              "img-src 'self' data: blob: http: https:", "media-src 'self' blob:",
            ].join('; '),
          },
        }],
      },
    ],
  },
});
