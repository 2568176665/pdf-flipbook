import { createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FlipbookViewer, type FlipbookHandle } from './components/FlipbookViewer';
import flipbookCss from './styles/flipbook.css?inline';
import type { Direction, EngineKind, FlipbookOptions, PageMode, ThemeMode } from './types/flipbook';

const HOST_STYLES = `
:host {
  display: block;
  width: 100%;
  height: 100%;
  min-height: 320px;
  container-type: inline-size;
  font: inherit;
}
.fb-wc-mount {
  width: 100%;
  height: 100%;
}
`;

export class PdfFlipbookElement extends HTMLElement {
  public static readonly observedAttributes = [
    'src',
    'page',
    'engine',
    'theme',
    'page-mode',
    'direction',
    'sound',
    'download',
    'search',
    'max-dpr',
  ];

  private shadowRootRef: ShadowRoot;
  private mountEl: HTMLDivElement;
  private reactRoot: Root | null = null;
  private viewerRef = createRef<FlipbookHandle>();

  constructor() {
    super();
    this.shadowRootRef = this.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = `${HOST_STYLES}\n${flipbookCss}`;
    this.mountEl = document.createElement('div');
    this.mountEl.className = 'fb-wc-mount';
    this.mountEl.setAttribute('part', 'viewer');

    this.shadowRootRef.append(styleEl, this.mountEl);
  }

  public connectedCallback(): void {
    this.renderViewer();
  }

  public disconnectedCallback(): void {
    this.unmountViewer();
  }

  public attributeChangedCallback(
    name: string,
    oldValue: string | null,
    newValue: string | null,
  ): void {
    if (oldValue === newValue || !this.isConnected) return;
    if (name === 'page' && this.viewerRef.current) {
      if (!newValue) {
        this.viewerRef.current.gotoPage(1);
        return;
      }
      const trimmed = newValue.trim();
      if (/^\d+$/.test(trimmed)) {
        this.viewerRef.current.gotoPage(parseInt(trimmed, 10));
        return;
      }
    }
    if (name === 'theme' && this.viewerRef.current && newValue) {
      if (newValue === 'light' || newValue === 'dark' || newValue === 'auto') {
        this.viewerRef.current.setTheme(newValue);
        // Keep the React prop in sync so later renders do not restore a stale
        // theme from the previous attribute value.
        this.renderViewer();
        return;
      }
    }
    this.renderViewer();
  }

  public getHandle(): FlipbookHandle | null {
    return this.viewerRef.current;
  }

  private buildOptions(): FlipbookOptions | null {
    const src = this.getAttribute('src');
    if (!src) return null;

    const pageAttr = this.getAttribute('page');
    const engineAttr = this.getAttribute('engine');
    const themeAttr = this.getAttribute('theme');
    const pageModeAttr = this.getAttribute('page-mode');
    const directionAttr = this.getAttribute('direction');
    const soundAttr = this.getAttribute('sound');
    const downloadAttr = this.getAttribute('download');
    const searchAttr = this.getAttribute('search');
    const maxDprAttr = this.getAttribute('max-dpr');

    const engine: 'auto' | EngineKind =
      engineAttr === 'webgl' || engineAttr === 'css' ? engineAttr : 'auto';
    const theme: ThemeMode =
      themeAttr === 'light' || themeAttr === 'dark' || themeAttr === 'auto'
        ? themeAttr
        : 'light';
    const pageMode: PageMode | 'auto' =
      pageModeAttr === 'single' || pageModeAttr === 'double' ? pageModeAttr : 'auto';
    const direction: Direction = directionAttr === 'rtl' ? 'rtl' : 'ltr';

    const parsedMaxDpr = maxDprAttr ? parseFloat(maxDprAttr) : 2;
    const maxDpr =
      Number.isFinite(parsedMaxDpr) && parsedMaxDpr > 0
        ? Math.max(1, parsedMaxDpr)
        : 2;

    return {
      source: src,
      openPage: pageAttr ? Math.max(1, parseInt(pageAttr, 10) || 1) : 1,
      engine,
      theme,
      pageMode,
      direction,
      soundEnable: soundAttr !== 'false',
      enableDownload: downloadAttr !== 'false',
      search: searchAttr !== 'false',
      maxDpr,
      onPageChange: (page, totalPages) => {
        this.dispatchEvent(
          new CustomEvent('pagechange', {
            detail: { page, totalPages },
            bubbles: true,
            composed: true,
          }),
        );
      },
      onReady: (totalPages) => {
        this.dispatchEvent(
          new CustomEvent('ready', {
            detail: { totalPages },
            bubbles: true,
            composed: true,
          }),
        );
      },
    };
  }

  private unmountViewer(): void {
    const root = this.reactRoot;
    const viewerRef = this.viewerRef;
    this.reactRoot = null;
    // Render into a fresh ref on the next mount so an asynchronous React
    // commit from the old root can never overwrite the new handle.
    this.viewerRef = createRef<FlipbookHandle>();
    try {
      viewerRef.current?.dispose();
    } catch {
      // Disposal is best-effort while tearing down an embedded element.
    }
    try {
      root?.unmount();
    } catch {
      // Ignore unmount errors for an already detached root.
    }
  }

  private renderViewer(): void {
    const options = this.buildOptions();
    if (!options) {
      this.unmountViewer();
      return;
    }
    if (!this.reactRoot) {
      this.reactRoot = createRoot(this.mountEl);
    }
    this.reactRoot.render(createElement(FlipbookViewer, { ...options, ref: this.viewerRef }));
  }
}

export function registerFlipbookElement(tagName = 'pdf-flipbook'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, PdfFlipbookElement);
  }
}
