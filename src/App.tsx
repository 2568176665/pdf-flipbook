import { useMemo, useRef } from 'react';
import { FlipbookViewer, type FlipbookHandle } from './components/FlipbookViewer';
import type { EngineKind, PageMode, ThemeMode } from './types/flipbook';

function parseQueryConfig() {
  if (typeof window === 'undefined') {
    return {
      source: '/pdf/Product Catalog.pdf',
      engine: 'auto' as const,
      theme: 'light' as ThemeMode,
      pageMode: 'auto' as PageMode | 'auto',
      openPage: 1,
      duration: 700,
      cacheBudgetBytes: 96 * 1024 * 1024,
      maxDpr: 2,
      showContactWidget: true,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const source = params.get('pdf') || '/pdf/Product Catalog.pdf';
  const engineParam = params.get('engine');
  const engine: 'auto' | EngineKind =
    engineParam === 'webgl' || engineParam === 'css' ? engineParam : 'auto';
  const themeParam = params.get('theme');
  const theme: ThemeMode =
    themeParam === 'dark' || themeParam === 'light' || themeParam === 'auto'
      ? themeParam
      : 'light';
  const modeParam = params.get('mode');
  const pageMode: PageMode | 'auto' =
    modeParam === 'single' || modeParam === 'double' ? modeParam : 'auto';
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const pageParam = parseInt(hash.get('page') || params.get('page') || '1', 10);
  const openPage = Number.isFinite(pageParam) && pageParam >= 1 ? pageParam : 1;
  const durationParam = parseInt(params.get('duration') || '700', 10);
  const duration = Number.isFinite(durationParam) && durationParam >= 50 ? durationParam : 700;
  const budgetMb = parseFloat(params.get('budgetMb') || '96');
  const cacheBudgetBytes =
    Number.isFinite(budgetMb) && budgetMb > 0 ? Math.round(budgetMb * 1024 * 1024) : 96 * 1024 * 1024;
  const maxDprParam = parseFloat(params.get('maxDpr') || '2');
  const maxDpr = Number.isFinite(maxDprParam) && maxDprParam >= 1 ? maxDprParam : 2;
  const showContactWidget = params.get('contact') !== '0';

  return {
    source,
    engine,
    theme,
    pageMode,
    openPage,
    duration,
    cacheBudgetBytes,
    maxDpr,
    showContactWidget,
  };
}

export function App() {
  const handleRef = useRef<FlipbookHandle | null>(null);
  const config = useMemo(() => parseQueryConfig(), []);

  return (
    <main id="main-content" style={{ width: '100%', height: '100%' }}>
      <h1 className="visually-hidden">Great-Will Product Manual</h1>
      <FlipbookViewer
        ref={(handle) => {
          handleRef.current = handle;
          if (typeof window !== 'undefined') {
            (window as Window & { __FLIPBOOK_HANDLE__?: FlipbookHandle | null }).__FLIPBOOK_HANDLE__ =
              handle;
          }
        }}
        source={config.source}
        engine={config.engine}
        theme={config.theme}
        pageMode={config.pageMode}
        openPage={config.openPage}
        duration={config.duration}
        cacheBudgetBytes={config.cacheBudgetBytes}
        maxDpr={config.maxDpr}
        backgroundImage="/images/bg.webp"
        soundEnable={true}
        soundFile="/sound/turn2.mp3"
        enableDownload={true}
        search={true}
        enableAnnotation={true}
        showContactWidget={config.showContactWidget}
        title="Great-Will Product Manual"
      />
    </main>
  );
}
