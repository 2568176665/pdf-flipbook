import { clamp } from './types';

interface TurnState {
  progress: number;
  targetProgress: number;
  velocity: number;
  elapsed?: number;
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

export function setTurnTarget(sheet: TurnState, target: number, animate: boolean): void {
  if (!animate) {
    sheet.progress = target;
    sheet.velocity = 0;
    sheet.elapsed = undefined;
  } else if (target !== sheet.targetProgress) {
    // A drag or an interrupted turn must keep its existing velocity.
    sheet.elapsed = sheet.progress === sheet.targetProgress && !sheet.velocity ? 0 : undefined;
  }
  sheet.targetProgress = target;
}

export function advancePage(sheet: TurnState, duration: number, dt: number): boolean {
  if (sheet.elapsed === undefined) return stepTurn(sheet, 7.5 / duration, dt);
  sheet.elapsed += dt;
  const remaining = Math.max(0, 1 - sheet.elapsed / duration) ** 1.55;
  sheet.progress = sheet.targetProgress === 1 ? 1 - remaining : remaining;
  if (remaining === 0) sheet.elapsed = undefined;
  return remaining > 0;
}

// Only the projection of paper that has crossed the spine can cast a shadow on the other side.
export function pageExtents(
  sheets: readonly { visible: boolean; progress: number }[],
  single: boolean,
) {
  if (single) return { left: 0, right: 1, shift: -0.5 };
  let min = 1;
  let max = 0;
  for (const sheet of sheets) {
    if (!sheet.visible) continue;
    min = Math.min(min, sheet.progress);
    max = Math.max(max, sheet.progress);
  }
  const left = Math.max(0, -Math.cos(max * Math.PI));
  const right = Math.max(0, Math.cos(min * Math.PI));
  const shift = (centerWeight(max) - centerWeight(1 - min)) / 2;
  return { left, right, shift };
}

// Begin recentering before the cover crosses vertical, independently of its shadow.
function centerWeight(progress: number): number {
  const t = clamp((progress - 0.21) / 0.79, 0, 1);
  return (t * t * (3 - 2 * t)) ** 1.65;
}
