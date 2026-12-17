import { CssFlipEngine } from './css/CssFlipEngine';
import { resolveEngineKind } from './detectEngine';
import type { FlipEngine, FlipEngineCallbacks } from './types';
import { WebGLFlipEngine } from './webgl/WebGLFlipEngine';
import type { EngineKind } from '../types/flipbook';

export function createFlipEngine(
  preferred: 'auto' | EngineKind,
  callbacks: FlipEngineCallbacks,
): FlipEngine {
  const resolved = resolveEngineKind(preferred);
  if (resolved === 'webgl') {
    try {
      return new WebGLFlipEngine(callbacks);
    } catch {
      return new CssFlipEngine(callbacks);
    }
  }
  return new CssFlipEngine(callbacks);
}
