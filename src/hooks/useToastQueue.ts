import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToastMessage } from '../components/Toast';

export type ToastKind = ToastMessage['type'];

export function useToastQueue(autoDismissMs = 4500, maxVisible = 10) {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const removeToast = useCallback((id: string) => {
    const existing = timersRef.current.get(id);
    if (existing !== undefined) {
      clearTimeout(existing);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const addToast = useCallback(
    (type: ToastKind, title: string, description?: string) => {
      const id = 'toast_' + Date.now() + Math.random().toString(36).substring(2, 6);
      setToasts((prev) => [...prev.slice(-(maxVisible - 1)), { id, type, title, description }]);
      const timer = setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, autoDismissMs);
      timersRef.current.set(id, timer);
    },
    [autoDismissMs, maxVisible]
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  return { toasts, addToast, removeToast };
}
