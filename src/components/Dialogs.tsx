import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { PdfSearchMatch, PdfService } from '../pdf/pdfService';
import { CloseIcon } from './Icons';

function useModalDialogControl(open: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    // Fallback for browsers without <dialog closedby="any">
    let cleanupOutside: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return (
          e.clientX < r.left ||
          e.clientX > r.right ||
          e.clientY < r.top ||
          e.clientY > r.bottom
        );
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close();
        }
      };
      dialog.addEventListener('pointerdown', onDown);
      dialog.addEventListener('pointerup', onUp);
      cleanupOutside = () => {
        dialog.removeEventListener('pointerdown', onDown);
        dialog.removeEventListener('pointerup', onUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      cleanupOutside?.();
    };
  }, [onClose]);

  return dialogRef;
}

interface ShareDialogProps {
  open: boolean;
  shareUrl: string;
  onClose: () => void;
}

export function ShareDialog({ open, shareUrl, onClose }: ShareDialogProps) {
  const titleId = useId();
  const dialogRef = useModalDialogControl(open, onClose);
  const [copied, setCopied] = useState(false);
  const resetCopiedTimerRef = useRef<number | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    if (!open) {
      if (resetCopiedTimerRef.current !== null) {
        window.clearTimeout(resetCopiedTimerRef.current);
        resetCopiedTimerRef.current = null;
      }
      setCopied(false);
    }
    return () => {
      mountedRef.current = false;
      if (resetCopiedTimerRef.current !== null) {
        window.clearTimeout(resetCopiedTimerRef.current);
        resetCopiedTimerRef.current = null;
      }
    };
  }, [open]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      if (!mountedRef.current || !openRef.current) return;
      setCopied(true);
      if (resetCopiedTimerRef.current !== null) {
        window.clearTimeout(resetCopiedTimerRef.current);
      }
      resetCopiedTimerRef.current = window.setTimeout(() => {
        resetCopiedTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {
      // Clipboard fallback unavailable
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="fb-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
    >
      <div className="fb-dialog-header">
        <h1 id={titleId} className="fb-dialog-title">
          Share
        </h1>
        <form method="dialog">
          <button type="submit" className="fb-dialog-close" aria-label="Close share dialog">
            <CloseIcon style={{ width: 16, height: 16 }} />
          </button>
        </form>
      </div>

      <textarea
        className="fb-share-textarea"
        readOnly
        aria-label="Share URL"
        value={shareUrl}
        onClick={(e) => e.currentTarget.select()}
      />

      <div className="fb-share-actions">
        <button type="button" className="fb-share-pill" onClick={handleCopy}>
          {copied ? 'Copied!' : 'Copy Link'}
        </button>
        <a
          className="fb-share-pill"
          href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Facebook
        </a>
        <a
          className="fb-share-pill"
          href={`https://twitter.com/intent/tweet?url=${encodeURIComponent(shareUrl)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          X / Twitter
        </a>
        <a
          className="fb-share-pill"
          href={`mailto:?subject=${encodeURIComponent('Product Manual')}&body=${encodeURIComponent(shareUrl)}`}
        >
          Email
        </a>
      </div>
    </dialog>
  );
}

interface HelpDialogProps {
  open: boolean;
  onClose: () => void;
}

export function HelpDialog({ open, onClose }: HelpDialogProps) {
  const titleId = useId();
  const dialogRef = useModalDialogControl(open, onClose);

  return (
    <dialog
      ref={dialogRef}
      className="fb-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={titleId}
    >
      <div className="fb-dialog-header">
        <h1 id={titleId} className="fb-dialog-title">
          Keyboard &amp; Gestures
        </h1>
        <form method="dialog">
          <button type="submit" className="fb-dialog-close" aria-label="Close help dialog">
            <CloseIcon style={{ width: 16, height: 16 }} />
          </button>
        </form>
      </div>

      <ul className="fb-help-list">
        <li className="fb-help-item">
          <span>Previous / Next Page</span>
          <span>
            <kbd className="fb-kbd">←</kbd> <kbd className="fb-kbd">→</kbd>
          </span>
        </li>
        <li className="fb-help-item">
          <span>Zoom In / Out</span>
          <span>
            <kbd className="fb-kbd">+</kbd> <kbd className="fb-kbd">-</kbd> or Wheel
          </span>
        </li>
        <li className="fb-help-item">
          <span>Interactive Page Curl</span>
          <span>Drag page edge / corner</span>
        </li>
        <li className="fb-help-item" style={{ borderBottom: 0, paddingBottom: 0 }}>
          <span>Close Menus / Exit Fullscreen</span>
          <kbd className="fb-kbd">Esc</kbd>
        </li>
      </ul>
    </dialog>
  );
}

interface SearchPopoverProps {
  id: string;
  pdfService: PdfService;
  documentVersion: number;
  onNavigatePage: (pageNumber: number) => void;
  open?: boolean;
  onClose?: () => void;
}

export function SearchPopover({
  id,
  pdfService,
  documentVersion,
  onNavigatePage,
  open,
  onClose,
}: SearchPopoverProps) {
  const titleId = useId();
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<PdfSearchMatch[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (!query.trim()) {
      abortRef.current = null;
      setSearching(false);
      setResults([]);
      return;
    }

    setSearching(true);
    try {
      const matches = await pdfService.searchText(query, controller.signal);
      if (!controller.signal.aborted) {
        setResults(matches);
      }
    } catch {
      if (!controller.signal.aborted) {
        setResults([]);
      }
    } finally {
      if (!controller.signal.aborted) {
        setSearching(false);
        if (abortRef.current === controller) abortRef.current = null;
      }
    }
  };

  // Cancel in-flight work when the panel closes or the element unmounts.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const isOpen = () => {
      try {
        return dialog.matches(':popover-open');
      } catch {
        return false;
      }
    };
    const onToggle = (event: Event) => {
      const nextState = (event as ToggleEvent).newState;
      if (nextState === 'closed' || (nextState !== 'open' && !isOpen())) {
        abortRef.current?.abort();
        abortRef.current = null;
        setSearching(false);
        onCloseRef.current?.();
      }
    };
    dialog.addEventListener('toggle', onToggle);
    return () => {
      dialog.removeEventListener('toggle', onToggle);
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || typeof open !== 'boolean') return;
    const isOpen = () => {
      try {
        return dialog.matches(':popover-open');
      } catch {
        return false;
      }
    };
    if (open) {
      if (!isOpen() && typeof dialog.showPopover === 'function') {
        try {
          dialog.showPopover();
        } catch {
          // Ignore if the popover is already open or unsupported
        }
      }
    } else if (isOpen() && typeof dialog.hidePopover === 'function') {
      try {
        dialog.hidePopover();
      } catch {
        // Ignore
      }
    }
  }, [open]);

  // Results from another PDF must never be shown for the current document.
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSearching(false);
    setResults([]);
    setQuery('');
  }, [documentVersion]);

  return (
    <dialog
      ref={dialogRef}
      id={id}
      popover="manual"
      className="fb-search-dialog"
      aria-labelledby={titleId}
    >
      <div className="fb-dialog-header" style={{ marginBottom: 4 }}>
        <h2 id={titleId} className="fb-dialog-title" style={{ fontSize: 14 }}>
          Search PDF
        </h2>
        <button
          type="button"
          className="fb-dialog-close"
          aria-label="Close search"
          popoverTarget={id}
          popoverTargetAction="hide"
        >
          <CloseIcon style={{ width: 15, height: 15 }} />
        </button>
      </div>

      <form className="fb-search-form" onSubmit={handleSubmit}>
        <input
          type="search"
          className="fb-search-input"
          aria-label="Search text in PDF"
          placeholder="Search keyword..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="submit" className="fb-share-pill">
          Find
        </button>
      </form>

      <div className="fb-search-results" aria-live="polite">
        {searching && (
          <span style={{ fontSize: 12, color: 'var(--fb-fg-muted)' }}>Searching…</span>
        )}
        {!searching && results.length === 0 && query.trim() !== '' && (
          <span style={{ fontSize: 12, color: 'var(--fb-fg-muted)' }}>No matches found.</span>
        )}
        {results.map((hit) => (
          <button
            key={hit.pageNumber}
            type="button"
            className="fb-search-hit"
            onClick={() => onNavigatePage(hit.pageNumber)}
          >
            <span className="fb-search-hit-page">
              Page {hit.pageNumber} ({hit.matchCount})
            </span>
            <span className="fb-search-hit-snippet">{hit.snippet}</span>
          </button>
        ))}
      </div>
    </dialog>
  );
}
