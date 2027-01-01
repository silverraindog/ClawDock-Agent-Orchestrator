import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export interface SlidingIndicatorMetrics {
  left: number;
  top: number;
  width: number;
  height: number;
  opacity: number;
}

const INITIAL_METRICS: SlidingIndicatorMetrics = {
  left: 0,
  top: 0,
  width: 0,
  height: 0,
  opacity: 0,
};

export function useSlidingTabIndicator<T extends HTMLElement = HTMLDivElement>(
  activeKey: string,
  snapKey = ''
) {
  const containerRef = useRef<T | null>(null);
  const prevSnapKeyRef = useRef<string>(snapKey);
  const hasMeasuredOnceRef = useRef(false);

  const [metrics, setMetrics] = useState<SlidingIndicatorMetrics>(INITIAL_METRICS);
  const [isInstant, setIsInstant] = useState(true);

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;

    const activeTab = container.querySelector(
      '[role="tab"][aria-selected="true"]'
    ) as HTMLElement | null;

    if (!activeTab) {
      setMetrics((prev) => (prev.opacity === 0 ? prev : { ...prev, opacity: 0 }));
      return;
    }

    const width = activeTab.offsetWidth;
    const height = activeTab.offsetHeight;
    if (width <= 0 || height <= 0) {
      return;
    }

    const left = activeTab.offsetLeft;
    const top = activeTab.offsetTop;

    setMetrics((prev) => {
      if (
        prev.left === left &&
        prev.top === top &&
        prev.width === width &&
        prev.height === height &&
        prev.opacity === 1
      ) {
        return prev;
      }
      return { left, top, width, height, opacity: 1 };
    });

    if (!hasMeasuredOnceRef.current) {
      hasMeasuredOnceRef.current = true;
    }
  }, []);

  useLayoutEffect(() => {
    const snapChanged = prevSnapKeyRef.current !== snapKey;
    prevSnapKeyRef.current = snapKey;

    if (snapChanged || !hasMeasuredOnceRef.current) {
      setIsInstant(true);
    }

    measure();

    const container = containerRef.current;
    const activeTab = container?.querySelector(
      '[role="tab"][aria-selected="true"]'
    ) as HTMLElement | null;

    if (activeTab && typeof activeTab.scrollIntoView === 'function') {
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      try {
        activeTab.scrollIntoView({
          behavior: prefersReducedMotion || snapChanged ? 'auto' : 'smooth',
          block: 'nearest',
          inline: 'nearest',
        });
      } catch {
        // jsdom / older browsers without ScrollIntoViewOptions
      }
    }

    let rafId = 0;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        setIsInstant(false);
      });
    } else {
      setIsInstant(false);
    }

    return () => {
      if (rafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
    };
  }, [activeKey, snapKey, measure]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleResize = () => measure();
    window.addEventListener('resize', handleResize);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => measure());
      observer.observe(container);
      const activeTab = container.querySelector('[role="tab"][aria-selected="true"]');
      if (activeTab) {
        observer.observe(activeTab);
      }
    }

    let cancelled = false;
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) measure();
      });
    }

    return () => {
      cancelled = true;
      window.removeEventListener('resize', handleResize);
      observer?.disconnect();
    };
  }, [activeKey, measure]);

  const isMeasured = metrics.width > 0 && metrics.opacity > 0;

  return {
    containerRef,
    metrics,
    isMeasured,
    isInstant,
  };
}
