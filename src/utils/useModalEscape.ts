import { useEffect } from 'react';

/**
 * Invokes `onClose` when the user presses Escape while a modal is open and not busy.
 */
export function useModalEscape(
  isOpen: boolean,
  onClose: () => void,
  disabled = false
): void {
  useEffect(() => {
    if (!isOpen || disabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, disabled, onClose]);
}
