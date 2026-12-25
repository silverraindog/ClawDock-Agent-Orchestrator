import type React from 'react';

/**
 * Handles Left/Right/Home/End keyboard navigation inside an ARIA `role="tablist"` container.
 * Cycles across enabled `[role="tab"]` elements within `e.currentTarget`, calls `onSelect`
 * with the matching ID from `tabIds`, and moves focus to the newly selected tab button.
 */
export function handleAriaTabListKeyDown<T extends string>(
  e: React.KeyboardEvent<HTMLElement>,
  tabIds: readonly T[],
  currentId: T,
  onSelect: (nextId: T) => void
): void {
  if (
    e.key !== 'ArrowRight' &&
    e.key !== 'ArrowLeft' &&
    e.key !== 'Home' &&
    e.key !== 'End'
  ) {
    return;
  }
  if (tabIds.length === 0) return;

  e.preventDefault();
  const currentIdx = Math.max(0, tabIds.indexOf(currentId));
  let nextIdx = currentIdx;
  if (e.key === 'ArrowRight') {
    nextIdx = (currentIdx + 1) % tabIds.length;
  } else if (e.key === 'ArrowLeft') {
    nextIdx = (currentIdx - 1 + tabIds.length) % tabIds.length;
  } else if (e.key === 'Home') {
    nextIdx = 0;
  } else if (e.key === 'End') {
    nextIdx = tabIds.length - 1;
  }

  const nextId = tabIds[nextIdx];
  if (nextId !== undefined) {
    onSelect(nextId);
  }

  const container = e.currentTarget;
  if (container && typeof container.querySelectorAll === 'function') {
    const tabs = Array.from(
      container.querySelectorAll('[role="tab"]:not([disabled])')
    ) as HTMLElement[];
    tabs[nextIdx]?.focus();
  }
}
