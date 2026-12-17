import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  publicDir: false,
  build: {
    target: 'esnext',
    outDir: 'dist-lib',
    lib: {
      entry: {
        'pdf-flipbook': fileURLToPath(new URL('./src/lib.ts', import.meta.url)),
        'pdf-flipbook-element': fileURLToPath(new URL('./src/wc.ts', import.meta.url)),
      },
      cssFileName: 'pdf-flipbook',
      formats: ['es'],
      fileName: (_format, entryName) => `${entryName}.js`,
    },
    rollupOptions: {
      external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'three', 'pdfjs-dist'],
    },
  },
  worker: {
    format: 'es',
  },
});
