import type { IncomingMessage, ServerResponse } from 'node:http';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// Vite's static server only sends Accept-Ranges on explicit range requests.
// PDF.js requires it on the initial response to enable range loading, so
// advertise range support for PDF files on dev and preview servers.
function pdfRangeHeaders(): Plugin {
  const apply = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (req.url && /\.pdf(?:$|\?)/i.test(req.url)) {
      res.setHeader('Accept-Ranges', 'bytes');
    }
    next();
  };
  return {
    name: 'pdf-range-headers',
    configureServer(server) {
      server.middlewares.use(apply);
    },
    configurePreviewServer(server) {
      server.middlewares.use(apply);
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfRangeHeaders()],
  build: {
    target: 'esnext',
    sourcemap: true,
  },
  worker: {
    format: 'es',
  },
});
