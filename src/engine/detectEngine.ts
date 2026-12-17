import type { EngineKind } from '../types/flipbook';

export interface DeviceCapabilities {
  webgl2: boolean;
  lowEndDevice: boolean;
}

export function detectWebGL2Support(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
      failIfMajorPerformanceCaveat: false,
    });
    if (!gl) return false;
    // Lose context immediately so probe doesn't consume a WebGL slot
    const ext = gl.getExtension('WEBGL_lose_context');
    ext?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export function isLowEndDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const cores = navigator.hardwareConcurrency ?? 4;
  const deviceMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const lowCores = cores <= 2;
  const lowMemory = typeof deviceMemory === 'number' && deviceMemory <= 2;
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return lowCores || lowMemory || reducedMotion;
}

export function resolveEngineKind(preferred: 'auto' | EngineKind = 'auto'): EngineKind {
  if (preferred === 'css') return 'css';
  const hasWebGL2 = detectWebGL2Support();
  if (preferred === 'webgl') {
    return hasWebGL2 ? 'webgl' : 'css';
  }
  if (!hasWebGL2 || isLowEndDevice()) {
    return 'css';
  }
  return 'webgl';
}
