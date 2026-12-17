import { clamp } from './types';

interface TurnState {
  progress: number;
  targetProgress: number;
  velocity: number;
}

export function stepTurn(sheet: TurnState, omega: number, dt: number): boolean {
  const offset = sheet.progress - sheet.targetProgress;
  if (Math.abs(offset) <= 0.001 && Math.abs(sheet.velocity) <= 0.002) {
    sheet.progress = sheet.targetProgress;
    sheet.velocity = 0;
    return false;
  }

  // Exact critically damped motion stays stable even when omega * dt exceeds 1.
  const slope = sheet.velocity + omega * offset;
  const decay = Math.exp(-omega * dt);
  const next = sheet.targetProgress + (offset + slope * dt) * decay;
  sheet.progress = clamp(next, 0, 1);
  sheet.velocity = next === sheet.progress ? (sheet.velocity - omega * slope * dt) * decay : 0;
  return true;
}
