import { createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FlipbookViewer, type FlipbookHandle } from './components/FlipbookViewer';
import './styles/flipbook.css';
import type { FlipbookOptions } from './types/flipbook';

export { FlipbookViewer, type FlipbookHandle } from './components/FlipbookViewer';
export { createFlipEngine, createMountedFlipEngine } from './engine/createFlipEngine';
export { CssFlipEngine } from './engine/css/CssFlipEngine';
export { detectWebGL2Support, isLowEndDevice, resolveEngineKind } from './engine/detectEngine';
export { RafLoop } from './engine/rafLoop';
export * from './engine/types';
export { WebGLFlipEngine } from './engine/webgl/WebGLFlipEngine';
export { PageCacheManager, computeEffectiveDpr, computePrefetchPlan, computeTextureDimensions } from './pdf/pageCache';
export { PdfService } from './pdf/pdfService';
export { createFlipbookStore } from './store/flipbookStore';
export * from './types/flipbook';

export interface FlipbookInstance {
  getHandle: () => FlipbookHandle | null;
  destroy: () => void;
}

export function createFlipbook(
  container: HTMLElement,
  options: FlipbookOptions,
): FlipbookInstance {
  const ref = createRef<FlipbookHandle>();
  const root: Root = createRoot(container);
  let destroyed = false;
  root.render(createElement(FlipbookViewer, { ...options, ref }));

  return {
    getHandle: () => ref.current,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      ref.current?.dispose();
      root.unmount();
    },
  };
}
