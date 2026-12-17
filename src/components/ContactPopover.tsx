import { useEffect, useId, useRef, useState } from 'react';
import type { IconType } from 'react-icons';
import { FaFacebook, FaGlobe, FaLinkedin, FaWhatsapp, FaYoutube } from 'react-icons/fa6';

interface ContactLinkItem {
  id?: string;
  href: string;
  label: string;
  icon: IconType;
  color?: string;
}

const CONTACT_LINKS: ContactLinkItem[] = [
  {
    id: 'whatsapp-link',
    href: 'https://api.whatsapp.com/send?phone=8613531717068',
    label: 'WhatsApp',
    icon: FaWhatsapp,
    color: '#25D366',
  },
  {
    href: 'https://www.linkedin.com/company/greatwillgps/',
    label: 'LinkedIn',
    icon: FaLinkedin,
    color: '#0A66C2',
  },
  {
    href: 'https://www.facebook.com/HuizhouGreatWillGPSDashcam',
    label: 'Facebook',
    icon: FaFacebook,
    color: '#0866FF',
  },
  {
    id: 'website-link',
    href: 'https://greatwilliot.com/',
    label: 'Official website',
    icon: FaGlobe,
  },
  {
    href: 'https://www.youtube.com/@GpsTrackerFactorySupplier',
    label: 'YouTube',
    icon: FaYoutube,
    color: '#FF0033',
  },
];

export function ContactPopover() {
  const popupId = useId();
  const containerRef = useRef<HTMLElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const openedByHoverAtRef = useRef(-Infinity);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const popup = popupRef.current;
    const container = containerRef.current;
    const toggle = toggleRef.current;
    if (!popup || !container || !toggle) return;

    const handleToggle = (e: Event) => {
      const ev = e as ToggleEvent;
      setExpanded(ev.newState === 'open');
    };
    popup.addEventListener('toggle', handleToggle);

    const isOpen = () => {
      try {
        return popup.matches(':popover-open');
      } catch {
        return false;
      }
    };

    const openPopup = () => {
      if (!isOpen() && typeof popup.showPopover === 'function') {
        try {
          openedByHoverAtRef.current = performance.now();
          popup.showPopover();
        } catch {
          // Ignore
        }
      }
    };

    const closePopup = () => {
      if (isOpen() && typeof popup.hidePopover === 'function') {
        try {
          popup.hidePopover();
        } catch {
          // Ignore
        }
      }
    };

    const onPointerEnter = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' && window.matchMedia('(hover: hover)').matches) {
        openPopup();
      }
    };

    const onPointerLeave = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' && !container.contains(document.activeElement)) {
        closePopup();
      }
    };

    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget instanceof Node && !container.contains(e.relatedTarget)) {
        closePopup();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen()) {
        closePopup();
        toggle.focus();
      }
    };

    container.addEventListener('pointerenter', onPointerEnter);
    container.addEventListener('pointerleave', onPointerLeave);
    container.addEventListener('focusout', onFocusOut);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      popup.removeEventListener('toggle', handleToggle);
      container.removeEventListener('pointerenter', onPointerEnter);
      container.removeEventListener('pointerleave', onPointerLeave);
      container.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <aside ref={containerRef} id="floating-logo" aria-label="Contact">
      <button
        ref={toggleRef}
        type="button"
        id="contact-toggle"
        aria-label="Contact Us"
        aria-controls={popupId}
        aria-expanded={expanded}
        popoverTarget={popupId}
        onClick={(e) => {
          // Prevent click from immediately closing a popover just opened on pointerenter
          if (performance.now() - openedByHoverAtRef.current < 350) {
            e.preventDefault();
            openedByHoverAtRef.current = -Infinity;
          }
        }}
      >
        <img src="/images/logo.webp" alt="" className="logo" width={60} height={60} />
      </button>

      <div ref={popupRef} id={popupId} className="fb-contact-popup" popover="auto">
        <ul className="contact-list">
          {CONTACT_LINKS.map((item) => (
            <li key={item.href}>
              <a
                id={item.id}
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={item.label}
              >
                <item.icon size={24} color={item.color} aria-hidden="true" />
                <span>{item.label}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
