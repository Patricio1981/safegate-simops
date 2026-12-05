import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Index of the element that should receive focus when Tab wraps inside a dialog. */
export function wrapFocusIndex(current: number, count: number, backwards: boolean): number | null {
  if (count === 0) return null;
  if (backwards && current <= 0) return count - 1;
  if (!backwards && current >= count - 1) return 0;
  return null;
}

/**
 * Keyboard behaviour for Control Room dialogs (T38): Escape closes, Tab and Shift+Tab stay
 * inside the dialog, focus moves into the dialog when it opens and back where it was when it closes.
 */
export function useModalKeyboard(
  ref: RefObject<HTMLElement>,
  isOpen: boolean,
  onClose: () => void,
): void {
  // Keep the latest onClose without re-running the effect (which would steal focus on every render).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!isOpen) return undefined;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const root = ref.current;
    const focusables = () =>
      root ? (Array.from(root.querySelectorAll(FOCUSABLE)) as HTMLElement[]) : [];
    const initial = focusables();
    const autofocus = root?.querySelector<HTMLElement>('[autofocus], input, textarea, select');
    (autofocus ?? initial[0])?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      const current = items.indexOf(document.activeElement as HTMLElement);
      const target = wrapFocusIndex(current, items.length, event.shiftKey);
      if (target !== null) {
        event.preventDefault();
        items[target]?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus?.();
    };
  }, [ref, isOpen]);
}
