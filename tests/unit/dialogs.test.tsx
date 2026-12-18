import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShareDialog, SearchPopover } from '../../src/components/Dialogs';
import type { PdfSearchMatch, PdfService } from '../../src/pdf/pdfService';

interface SearchService {
  searchText: ReturnType<typeof vi.fn>;
}

function createDeferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSearchService(): { service: SearchService; pdfService: PdfService } {
  const service: SearchService = {
    searchText: vi.fn(
      async (_query: string, signal: AbortSignal): Promise<PdfSearchMatch[]> => {
        if (signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        return [];
      },
    ),
  };
  return { service, pdfService: service as unknown as PdfService };
}

function renderSearch(
  pdfService: PdfService,
  documentVersion = 1,
  onNavigatePage = vi.fn(),
) {
  const view = render(
    <SearchPopover
      id="test-search-popover"
      pdfService={pdfService}
      documentVersion={documentVersion}
      onNavigatePage={onNavigatePage}
    />,
  );
  const input = screen.getByLabelText('Search text in PDF') as HTMLInputElement;
  const form = input.closest('form');
  if (!form) throw new Error('Search form missing');
  return { ...view, input, form, onNavigatePage };
}

function submitQuery(input: HTMLInputElement, form: HTMLFormElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.submit(form);
}

function dispatchToggleState(dialog: Element, newState: 'open' | 'closed') {
  const event = new Event('toggle');
  Object.defineProperty(event, 'newState', { value: newState });
  dialog.dispatchEvent(event);
}

const originalShowModal = HTMLDialogElement.prototype.showModal;
const originalClose = HTMLDialogElement.prototype.close;

describe('Dialogs audit regressions', () => {
  let showModalSpy: ReturnType<typeof vi.fn>;
  let closeSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    showModalSpy = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    closeSpy = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
    HTMLDialogElement.prototype.showModal =
      showModalSpy as unknown as HTMLDialogElement['showModal'];
    HTMLDialogElement.prototype.close = closeSpy as unknown as HTMLDialogElement['close'];
  });

  afterEach(() => {
    cleanup();
    HTMLDialogElement.prototype.showModal = originalShowModal;
    HTMLDialogElement.prototype.close = originalClose;
    vi.restoreAllMocks();
    vi.useRealTimers();
    Reflect.deleteProperty(navigator as unknown as Record<string, unknown>, 'clipboard');
  });

  it('empty search submission cancels the previous search and clears searching', async () => {
    const { service, pdfService } = makeSearchService();
    const pending = createDeferred<PdfSearchMatch[]>();
    service.searchText.mockReturnValueOnce(pending.promise);
    const { input, form } = renderSearch(pdfService);

    submitQuery(input, form, 'alpha');
    expect(service.searchText).toHaveBeenCalledTimes(1);
    const signal = service.searchText.mock.calls[0]?.[1] as AbortSignal;
    expect(signal.aborted).toBe(false);
    expect(screen.getByText('Searching…')).toBeTruthy();

    submitQuery(input, form, '   ');
    expect(service.searchText).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(true);
    expect(screen.queryByText('Searching…')).toBeNull();
    expect(screen.queryByText('No matches found.')).toBeNull();

    await act(async () => {
      pending.resolve([{ pageNumber: 1, snippet: 'alpha', matchCount: 1 }]);
      await pending.promise;
    });
    expect(screen.queryByText('Page 1 (1)')).toBeNull();
  });

  it('closing the search popover cancels an in-flight search', async () => {
    const { service, pdfService } = makeSearchService();
    const pending = createDeferred<PdfSearchMatch[]>();
    service.searchText.mockReturnValueOnce(pending.promise);
    const { input, form, container } = renderSearch(pdfService);
    submitQuery(input, form, 'alpha');
    const signal = service.searchText.mock.calls[0]?.[1] as AbortSignal;
    expect(screen.getByText('Searching…')).toBeTruthy();

    const dialog = container.querySelector('.fb-search-dialog');
    if (!dialog) throw new Error('Search dialog missing');
    act(() => dispatchToggleState(dialog, 'closed'));
    expect(signal.aborted).toBe(true);
    expect(screen.queryByText('Searching…')).toBeNull();

    await act(async () => {
      pending.resolve([{ pageNumber: 3, snippet: 'alpha', matchCount: 1 }]);
      await pending.promise;
    });
    expect(screen.queryByText('Page 3 (1)')).toBeNull();
  });

  it('renders resolved matches and navigates to the selected page', async () => {
    const { service, pdfService } = makeSearchService();
    service.searchText.mockResolvedValueOnce([
      { pageNumber: 4, snippet: 'Needle on page four', matchCount: 2 },
    ]);
    const onNavigatePage = vi.fn();
    const { input, form } = renderSearch(pdfService, 1, onNavigatePage);
    submitQuery(input, form, 'needle');
    const hit = await screen.findByText('Page 4 (2)');
    fireEvent.click(hit.closest('button')!);
    expect(onNavigatePage).toHaveBeenCalledWith(4);
    expect(screen.queryByText('Searching…')).toBeNull();
  });

  it('clears old results, query and in-flight searches when the document changes', async () => {
    const { service, pdfService } = makeSearchService();
    service.searchText.mockResolvedValueOnce([
      { pageNumber: 2, snippet: 'old document match', matchCount: 1 },
    ]);
    const view = renderSearch(pdfService, 1);
    submitQuery(view.input, view.form, 'old');
    await screen.findByText('Page 2 (1)');

    const pending = createDeferred<PdfSearchMatch[]>();
    service.searchText.mockReturnValueOnce(pending.promise);
    submitQuery(view.input, view.form, 'new');
    expect(screen.getByText('Searching…')).toBeTruthy();
    const pendingSignal = service.searchText.mock.calls[1]?.[1] as AbortSignal;

    view.rerender(
      <SearchPopover
        id="test-search-popover"
        pdfService={pdfService}
        documentVersion={2}
        onNavigatePage={vi.fn()}
      />,
    );
    await waitFor(() => expect(view.input.value).toBe(''));
    expect(view.input.value).toBe('');
    expect(screen.queryByText('Page 2 (1)')).toBeNull();
    expect(screen.queryByText('Searching…')).toBeNull();
    expect(pendingSignal.aborted).toBe(true);
    expect(service.searchText).toHaveBeenCalledTimes(2);

    await act(async () => {
      pending.resolve([{ pageNumber: 5, snippet: 'stale result', matchCount: 1 }]);
      await pending.promise;
    });
    expect(screen.queryByText('Page 5 (1)')).toBeNull();
  });

  it('notifies onClose when a controlled search popover closes', () => {
    const { pdfService } = makeSearchService();
    const onClose = vi.fn();
    const { container } = render(
      <SearchPopover
        id="controlled-search"
        pdfService={pdfService}
        documentVersion={1}
        onNavigatePage={vi.fn()}
        open
        onClose={onClose}
      />,
    );
    const dialog = container.querySelector('.fb-search-dialog');
    if (!dialog) throw new Error('Search dialog missing');
    act(() => dispatchToggleState(dialog, 'closed'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not show a copied state if the share dialog closes before clipboard resolves', async () => {
    const pending = createDeferred<void>();
    const writeText = vi.fn(() => pending.promise);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const onClose = vi.fn();
    const view = render(
      <ShareDialog open shareUrl="https://example.com/view" onClose={onClose} />,
    );
    expect(showModalSpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Copy Link' }));
    expect(writeText).toHaveBeenCalledWith('https://example.com/view');

    view.rerender(
      <ShareDialog open={false} shareUrl="https://example.com/view" onClose={onClose} />,
    );
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    expect(screen.getByText('Copy Link')).toBeTruthy();
    expect(screen.queryByText('Copied!')).toBeNull();
  });
});
