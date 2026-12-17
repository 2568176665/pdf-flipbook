import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContactPopover } from '../../src/components/ContactPopover';

type PopupElement = HTMLElement;

function installPopoverBehavior(container: HTMLElement) {
  const popup = container.querySelector('.fb-contact-popup') as PopupElement | null;
  if (!popup) throw new Error('Contact popup missing');
  let open = false;
  const dispatchToggle = (value: 'open' | 'closed') => {
    open = value === 'open';
    const event = new Event('toggle');
    Object.defineProperty(event, 'newState', { value });
    popup.dispatchEvent(event);
  };
  Object.defineProperty(popup, 'matches', {
    configurable: true,
    value: (selector: string) => selector === ':popover-open' && open,
  });
  const showPopover = vi.fn(() => {
    if (open) throw new Error('already open');
    dispatchToggle('open');
  });
  const hidePopover = vi.fn(() => {
    if (!open) throw new Error('not open');
    dispatchToggle('closed');
  });
  popup.showPopover = showPopover;
  popup.hidePopover = hidePopover;
  return { popup, showPopover, hidePopover, isOpen: () => open };
}

function dispatchPointer(target: Element, type: 'pointerenter' | 'pointerleave', pointerType: string) {
  const event = new MouseEvent(type, { bubbles: type === 'pointerenter' });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  fireEvent(target, event);
}

const baseMatchMedia = window.matchMedia;

describe('ContactPopover regressions', () => {
  beforeEach(() => {
    window.matchMedia = vi.fn((query: string) => ({
      matches: query === '(hover: hover)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  });

  afterEach(() => {
    cleanup();
    window.matchMedia = baseMatchMedia;
    vi.restoreAllMocks();
  });

  it('opens on mouse hover, ignores touch, and mirrors native toggle events into aria-expanded', () => {
    const view = render(<ContactPopover />);
    const logo = view.container.querySelector('#floating-logo')!;
    const toggle = screen.getByRole('button', { name: 'Contact Us' });
    const { showPopover, hidePopover, isOpen } = installPopoverBehavior(view.container);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('popovertarget')).toBe(
      view.container.querySelector('.fb-contact-popup')?.id,
    );

    dispatchPointer(logo, 'pointerenter', 'touch');
    expect(showPopover).not.toHaveBeenCalled();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    dispatchPointer(logo, 'pointerenter', 'mouse');
    expect(showPopover).toHaveBeenCalledTimes(1);
    expect(isOpen()).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    dispatchPointer(logo, 'pointerleave', 'mouse');
    expect(hidePopover).toHaveBeenCalledTimes(1);
    expect(isOpen()).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on Escape and restores focus to the toggle', () => {
    const view = render(<ContactPopover />);
    const logo = view.container.querySelector('#floating-logo')!;
    const toggle = screen.getByRole('button', { name: 'Contact Us' });
    const { hidePopover, isOpen } = installPopoverBehavior(view.container);

    dispatchPointer(logo, 'pointerenter', 'mouse');
    expect(isOpen()).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(hidePopover).toHaveBeenCalledTimes(1);
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(toggle);
  });

  it('closes when focus leaves the contact menu but not when focus moves inside it', () => {
    const view = render(<ContactPopover />);
    const logo = view.container.querySelector('#floating-logo')!;
    const popup = view.container.querySelector('.fb-contact-popup')!;
    const link = screen.getByRole('link', { name: 'LinkedIn' });
    const { hidePopover } = installPopoverBehavior(view.container);

    dispatchPointer(logo, 'pointerenter', 'mouse');
    fireEvent.focusOut(logo, { relatedTarget: link });
    expect(hidePopover).not.toHaveBeenCalled();
    fireEvent.focusOut(logo, { relatedTarget: popup });
    expect(hidePopover).not.toHaveBeenCalled();
    fireEvent.focusOut(logo, { relatedTarget: document.body });
    expect(hidePopover).toHaveBeenCalledTimes(1);
  });

  it('exposes safe external contact links and stable link ids', () => {
    render(<ContactPopover />);
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(5);
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
      expect(link.getAttribute('rel')).toContain('noreferrer');
      expect(link.getAttribute('aria-label')).toBeTruthy();
      expect(link.getAttribute('href')).not.toMatch(/^mailto:/);
    }
    expect(screen.getByRole('link', { name: 'WhatsApp' }).id).toBe('whatsapp-link');
    expect(screen.getByRole('link', { name: 'Official website' }).id).toBe('website-link');
  });

  it('guards a hover-open from immediately toggling closed on click', () => {
    const view = render(<ContactPopover />);
    const logo = view.container.querySelector('#floating-logo')!;
    const toggle = screen.getByRole('button', { name: 'Contact Us' });
    const { showPopover, hidePopover, isOpen } = installPopoverBehavior(view.container);

    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    dispatchPointer(logo, 'pointerenter', 'mouse');
    expect(showPopover).toHaveBeenCalledTimes(1);
    now.mockReturnValue(1100);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => {
      toggle.dispatchEvent(click);
    });
    expect(click.defaultPrevented).toBe(true);
    expect(isOpen()).toBe(true);
    expect(hidePopover).not.toHaveBeenCalled();
  });
});
