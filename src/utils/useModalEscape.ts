import { useEffect, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled]):not([aria-hidden="true"])',
  'input:not([disabled]):not([type="hidden"]):not([aria-hidden="true"])',
  'select:not([disabled]):not([aria-hidden="true"])',
  'textarea:not([disabled]):not([aria-hidden="true"])',
  'iframe',
  'object',
  'embed',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
].join(', ');

interface ModalStackEntry {
  id: symbol;
  containerRef?: RefObject<HTMLElement | null>;
}

const openModalStack: ModalStackEntry[] = [];

function isElementFocusable(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') {
    return false;
  }
  if (el.getAttribute('aria-hidden') === 'true' || el.hidden) {
    return false;
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return false;
      }
    } catch {
      // Ignore synthetic DOM environments without computed style support
    }
  }
  return true;
}

export function getFocusableElements(container: ParentNode | null | undefined): HTMLElement[] {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => isElementFocusable(el));
}

export function getNextFocusTarget(
  container: ParentNode | null | undefined,
  activeElement: Element | null | undefined,
  shiftKey: boolean
): HTMLElement | null {
  const focusables = getFocusableElements(container);
  if (focusables.length === 0) return null;
  const currentIndex = activeElement ? focusables.indexOf(activeElement as HTMLElement) : -1;
  if (currentIndex === -1) {
    return shiftKey ? focusables[focusables.length - 1] : focusables[0];
  }
  if (shiftKey) {
    return currentIndex === 0 ? focusables[focusables.length - 1] : focusables[currentIndex - 1];
  }
  return currentIndex === focusables.length - 1 ? focusables[0] : focusables[currentIndex + 1];
}

function resolveTopModalContainer(entry: ModalStackEntry | undefined): HTMLElement | null {
  if (entry?.containerRef?.current) {
    return entry.containerRef.current;
  }
  if (typeof document === 'undefined') return null;
  const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
  if (dialogs.length === 0) return null;
  return dialogs[dialogs.length - 1];
}

/**
 * Registers Escape-to-close, stacked focus trapping (Tab/Shift+Tab wrap),
 * initial focus placement, and focus restoration when a modal dialog closes.
 */
export function useModalEscape(
  isOpen: boolean,
  onClose: () => void,
  disabled = false,
  containerRef?: RefObject<HTMLElement | null>
): void {
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined' || typeof document === 'undefined') return;

    const entry: ModalStackEntry = { id: Symbol('modal'), containerRef };
    openModalStack.push(entry);
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const isTopMost = () =>
      openModalStack.length > 0 && openModalStack[openModalStack.length - 1].id === entry.id;

    const rafId = window.requestAnimationFrame(() => {
      if (!isTopMost()) return;
      const container = resolveTopModalContainer(entry);
      if (!container) return;
      const active = document.activeElement;
      if (active && container.contains(active) && active !== container) {
        return;
      }
      const autoFocusTarget = container.querySelector<HTMLElement>('[data-autofocus], [autofocus]');
      if (autoFocusTarget && isElementFocusable(autoFocusTarget)) {
        autoFocusTarget.focus({ preventScroll: true });
        return;
      }
      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0].focus({ preventScroll: true });
      } else {
        if (!container.hasAttribute('tabindex')) {
          container.setAttribute('tabindex', '-1');
        }
        container.focus({ preventScroll: true });
      }
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isTopMost()) return;

      if (event.key === 'Escape') {
        if (disabled) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key === 'Tab') {
        const container = resolveTopModalContainer(entry);
        if (!container) return;
        const focusables = getFocusableElements(container);
        if (focusables.length === 0) {
          event.preventDefault();
          container.focus({ preventScroll: true });
          return;
        }
        const active = document.activeElement;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!active || !container.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus({ preventScroll: true });
          return;
        }
        if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus({ preventScroll: true });
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', handleKeyDown, true);
      const idx = openModalStack.findIndex((item) => item.id === entry.id);
      if (idx !== -1) {
        openModalStack.splice(idx, 1);
      }
      if (previouslyFocused && previouslyFocused.isConnected) {
        try {
          previouslyFocused.focus({ preventScroll: true });
        } catch {
          // Ignore focus errors if element is no longer focusable
        }
      }
    };
  }, [isOpen, onClose, disabled, containerRef]);
}
