import type React from 'react';

export interface TabKeyAccelerationState {
  lastKey: string;
  lastTimestamp: number;
  streak: number;
}

export interface TabStepMeta {
  step: number;
  accelerated: boolean;
  direction: 'prev' | 'next' | 'jump';
  key: string;
}

export interface AriaTabListKeyDownOptions<T extends string> {
  tracker?: TabKeyAccelerationState;
  now?: number;
  repeatWindowMs?: number;
  enableNumericShortcuts?: boolean;
  idPrefix?: string;
  resolveCurrentIndex?: (tabIds: readonly T[], currentId: T) => number;
  onStepChange?: (meta: TabStepMeta) => void;
}

export function createTabKeyAccelerationState(): TabKeyAccelerationState {
  return {
    lastKey: '',
    lastTimestamp: 0,
    streak: 0,
  };
}

/**
 * Computes the arrow-key step stride for keyboard acceleration.
 * - Initial presses move 1 tab cleanly.
 * - Holding Shift or holding an arrow key through repeated events ramps to 2x / 3x stride
 *   while preventing two-tab oscillation traps when stride === tabCount / 2.
 */
export function computeArrowStep(
  streak: number,
  tabCount: number,
  modifierShift = false
): number {
  if (tabCount <= 1) return 0;
  if (tabCount === 2) return 1;

  let candidate = modifierShift
    ? Math.max(2, streak >= 6 ? 3 : 2)
    : streak >= 6
      ? 3
      : streak >= 3
        ? 2
        : 1;

  candidate = Math.min(candidate, tabCount - 1);
  if (candidate > 1 && candidate * 2 === tabCount) {
    candidate -= 1;
  }
  return Math.max(1, candidate);
}

/**
 * Handles Left/Right/Home/End (plus Ctrl/Meta+Arrow jumps, Shift+Arrow & hold-repeat
 * acceleration, and optional 1-9 numeric shortcuts) inside an ARIA `role="tablist"` container.
 */
export function handleAriaTabListKeyDown<T extends string>(
  e: React.KeyboardEvent<HTMLElement>,
  tabIds: readonly T[],
  currentId: T,
  onSelect: (nextId: T) => void,
  options?: AriaTabListKeyDownOptions<T>
): void {
  if (tabIds.length === 0) return;

  const currentIdx = options?.resolveCurrentIndex
    ? Math.max(0, options.resolveCurrentIndex(tabIds, currentId))
    : Math.max(0, tabIds.indexOf(currentId));

  // Optional 1-9 direct hub jump when focus is inside the tablist without modifiers
  if (
    options?.enableNumericShortcuts &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    /^[1-9]$/.test(e.key)
  ) {
    const numIdx = Number(e.key) - 1;
    if (numIdx < tabIds.length) {
      e.preventDefault();
      if (options.tracker) {
        options.tracker.streak = 0;
        options.tracker.lastKey = '';
      }
      const nextId = tabIds[numIdx];
      if (nextId !== undefined) {
        onSelect(nextId);
        options.onStepChange?.({
          step: Math.abs(numIdx - currentIdx) || 1,
          accelerated: true,
          direction: 'jump',
          key: e.key,
        });
        focusTabElement(e.currentTarget, nextId, numIdx, options.idPrefix);
      }
    }
    return;
  }

  const isCtrlJump = Boolean(e.ctrlKey || e.metaKey);
  const isHome = e.key === 'Home' || (isCtrlJump && e.key === 'ArrowLeft');
  const isEnd = e.key === 'End' || (isCtrlJump && e.key === 'ArrowRight');
  const isArrowRight = !isCtrlJump && e.key === 'ArrowRight';
  const isArrowLeft = !isCtrlJump && e.key === 'ArrowLeft';

  if (!isHome && !isEnd && !isArrowRight && !isArrowLeft) {
    return;
  }

  e.preventDefault();

  const tracker = options?.tracker;
  const now = options?.now ?? Date.now();
  const repeatWindowMs = options?.repeatWindowMs ?? 300;

  let nextIdx = currentIdx;
  let step = 1;
  let accelerated = false;
  let direction: TabStepMeta['direction'] = 'jump';

  if (isHome) {
    nextIdx = 0;
    step = Math.max(1, currentIdx);
    accelerated = currentIdx > 1;
    if (tracker) {
      tracker.streak = 0;
      tracker.lastKey = '';
    }
  } else if (isEnd) {
    nextIdx = tabIds.length - 1;
    step = Math.max(1, nextIdx - currentIdx);
    accelerated = step > 1;
    if (tracker) {
      tracker.streak = 0;
      tracker.lastKey = '';
    }
  } else {
    direction = isArrowRight ? 'next' : 'prev';
    let streak = 1;

    if (tracker) {
      const sameKey = tracker.lastKey === e.key;
      const withinWindow = tracker.lastTimestamp > 0 && now - tracker.lastTimestamp <= repeatWindowMs;
      if (sameKey && withinWindow) {
        streak = tracker.streak + 1;
      } else {
        streak = 1;
      }
      tracker.lastKey = e.key;
      tracker.lastTimestamp = now;
      tracker.streak = streak;
    } else if (e.repeat) {
      streak = 3;
    }

    step = computeArrowStep(streak, tabIds.length, Boolean(e.shiftKey));
    accelerated = step > 1 || Boolean(e.shiftKey) || streak >= 3;

    if (isArrowRight) {
      nextIdx = (currentIdx + step) % tabIds.length;
    } else {
      nextIdx = (currentIdx - (step % tabIds.length) + tabIds.length) % tabIds.length;
    }
  }

  const nextId = tabIds[nextIdx];
  if (nextId !== undefined) {
    onSelect(nextId);
  }
  options?.onStepChange?.({
    step,
    accelerated,
    direction,
    key: e.key,
  });

  focusTabElement(e.currentTarget, nextId, nextIdx, options?.idPrefix);
}

function focusTabElement<T extends string>(
  container: HTMLElement | null | undefined,
  nextId: T | undefined,
  nextIdx: number,
  idPrefix?: string
): void {
  if (idPrefix && nextId !== undefined && typeof document !== 'undefined') {
    const byId = document.getElementById(`${idPrefix}${nextId}`);
    if (byId) {
      byId.focus();
      return;
    }
  }
  if (container && typeof container.querySelectorAll === 'function') {
    const tabs = Array.from(
      container.querySelectorAll('[role="tab"]:not([disabled])')
    ) as HTMLElement[];
    tabs[nextIdx]?.focus();
  }
}
