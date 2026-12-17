import { clamp, type SpreadSlotLayout } from './types';

interface GestureTarget {
  pages(): SpreadSlotLayout[];
  zoomed(): boolean;
  scrollWheel(): boolean;
  zoomRatio(): number;
  zoomAt(factor: number, x: number, y: number): void;
  pan(dx: number, dy: number): void;
  drag(right: boolean, amount: number, corner: number): void;
  release(commit: boolean, velocity: number): void;
  tap(right: boolean): void;
}

export function bindPageGestures(host: HTMLElement, target: GestureTarget): () => void {
  const events = new AbortController();
  const { signal } = events;
  let active: AbortController | undefined;

  host.addEventListener('wheel', (event) => {
    if (!target.scrollWheel()) return;
    if (!event.deltaY) return;
    event.preventDefault();
    const rect = host.getBoundingClientRect();
    const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? rect.height : 1;
    const ratio = target.zoomRatio();
    const factor = ratio ** clamp(-event.deltaY * unit / 100, -1, 1);
    target.zoomAt(factor, event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
  }, { passive: false, signal });

  host.addEventListener('pointerdown', (down) => {
    if (active || !down.isPrimary || down.button !== 0) return;
    const el = down.composedPath()[0];
    if (el instanceof Element && el.closest('a,button,input,textarea,select,[contenteditable],.annotationLayer section')) return;
    const rect = host.getBoundingClientRect();
    const x = down.clientX - rect.left;
    const y = down.clientY - rect.top;
    const page = target.pages().find(p =>
      x >= p.x && x <= p.x + p.width && y >= p.y && y <= p.y + p.height);
    const pan = target.zoomed();
    if (!page && !pan) return;
    const selecting = down.pointerType === 'mouse' && el instanceof Element && el.closest('.textLayer span');
    const threshold = down.pointerType === 'mouse' ? 5 : 10;
    const span = Math.max(160, (page?.width ?? rect.width) * 1.35);
    let last = down;
    let right: boolean | undefined;
    let velocity = 0;
    let amount = 0;
    let moved = false;
    active = new AbortController();
    const options = { signal: active.signal };

    window.addEventListener('pointermove', (e) => {
      if (e.pointerId !== down.pointerId) return;
      const dx = e.clientX - down.clientX;
      const dy = e.clientY - down.clientY;
      if (!moved) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < threshold) return;
        moved = true;
        if (!pan && !selecting && Math.abs(dx) > Math.abs(dy)) right = dx < 0;
      }
      if (pan) {
        target.pan(e.clientX - last.clientX, e.clientY - last.clientY);
      } else if (right !== undefined && page) {
        amount = clamp((right ? -dx : dx) / span, 0, 1);
        velocity = (last.clientX - e.clientX) * 1000 / (span * Math.max(8, e.timeStamp - last.timeStamp));
        target.drag(right, amount, clamp(1 - 2 * (y - page.y) / page.height, -1, 1));
      }
      last = e;
    }, options);

    const finish = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      active?.abort();
      active = undefined;
      const cancelled = e.type === 'pointercancel';
      if (right !== undefined) {
        if (cancelled || e.timeStamp - last.timeStamp > 100) velocity = 0;
        const flick = amount > 0.05 && (right ? velocity : -velocity) > 0.9;
        target.release(!cancelled && (amount >= 0.23 || flick), clamp(velocity, -3.5, 3.5));
      } else if (!cancelled && !moved && !pan && page && !window.getSelection()?.toString()) {
        target.tap(page.side === 'single' ? x >= page.x + page.width / 2 : page.side === 'right');
      }
    };
    window.addEventListener('pointerup', finish, options);
    window.addEventListener('pointercancel', finish, options);
  }, { signal });

  return () => {
    active?.abort();
    events.abort();
  };
}
