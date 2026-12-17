import { describe, expect, it } from 'vitest';
import { createFlipbookStore } from '../../src/store/flipbookStore';

describe('flipbookStore', () => {
  it('isolates state per viewer instance and updates low-frequency UI state', () => {
    const storeA = createFlipbookStore({ initialPage: 1, themeMode: 'light', resolvedTheme: 'light' });
    const storeB = createFlipbookStore({ initialPage: 5, themeMode: 'dark', resolvedTheme: 'dark' });

    expect(storeA.getState().currentPage).toBe(1);
    expect(storeB.getState().currentPage).toBe(5);

    storeA.getState().setDocumentLoaded({
      totalPages: 12,
      title: 'Test Doc',
      outline: [],
      initialPage: 1,
    });
    expect(storeA.getState().totalPages).toBe(12);
    expect(storeB.getState().totalPages).toBe(0);

    storeA.getState().toggleSidebar('thumbnails');
    expect(storeA.getState().activeSidebar).toBe('thumbnails');
    storeA.getState().toggleSidebar('thumbnails');
    expect(storeA.getState().activeSidebar).toBe('none');

    storeA.getState().toggleSound();
    expect(storeA.getState().soundEnabled).toBe(false);
  });
});
