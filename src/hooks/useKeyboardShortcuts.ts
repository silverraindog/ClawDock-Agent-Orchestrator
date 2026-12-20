import { useEffect } from 'react';

export interface KeyboardShortcutsOptions {
  hasOpenModal: boolean;
  onToggleCommandPalette: () => void;
  onSaveConfig: () => void;
  onOpenSnapshotHistory: () => void;
  onOpenConfigBackup: () => void;
  onToggleShortcutsHelp: () => void;
  onSwitchAgentByIndex: (index: number) => void;
  onUndo?: () => void;
  onRedo?: () => void;
}

export function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable === true) return true;
  if (typeof el.getAttribute === 'function' && el.getAttribute('contenteditable') === 'true') {
    return true;
  }
  return false;
}

export function useKeyboardShortcuts({
  hasOpenModal,
  onToggleCommandPalette,
  onSaveConfig,
  onOpenSnapshotHistory,
  onOpenConfigBackup,
  onToggleShortcutsHelp,
  onSwitchAgentByIndex,
  onUndo,
  onRedo,
}: KeyboardShortcutsOptions): void {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      const keyLower = event.key.toLowerCase();

      // Ctrl/Cmd + K -> Command palette
      if (mod && !event.shiftKey && !event.altKey && keyLower === 'k') {
        event.preventDefault();
        onToggleCommandPalette();
        return;
      }

      // Ctrl/Cmd + S -> Save active agent config
      if (mod && !event.shiftKey && !event.altKey && keyLower === 's') {
        event.preventDefault();
        onSaveConfig();
        return;
      }

      // Ctrl/Cmd + Shift + H -> Snapshot history
      if (mod && event.shiftKey && !event.altKey && keyLower === 'h') {
        event.preventDefault();
        onOpenSnapshotHistory();
        return;
      }

      // Ctrl/Cmd + Shift + B -> Config backup / import
      if (mod && event.shiftKey && !event.altKey && keyLower === 'b') {
        event.preventDefault();
        onOpenConfigBackup();
        return;
      }

      // Ctrl/Cmd + Z / Ctrl/Cmd + Shift + Z / Ctrl + Y -> Config undo/redo (outside editable fields)
      if (mod && !event.altKey && !hasOpenModal && !isEditableTarget(event.target)) {
        if (keyLower === 'z' && !event.shiftKey && onUndo) {
          event.preventDefault();
          onUndo();
          return;
        }
        if (((keyLower === 'z' && event.shiftKey) || (keyLower === 'y' && !event.shiftKey)) && onRedo) {
          event.preventDefault();
          onRedo();
          return;
        }
      }

      // Alt + 1..4 -> Quick agent switch even when typing in an input
      if (event.altKey && !mod && !event.shiftKey && !hasOpenModal) {
        if (event.key >= '1' && event.key <= '4') {
          event.preventDefault();
          onSwitchAgentByIndex(Number(event.key) - 1);
          return;
        }
      }

      // Single-key shortcuts only fire outside editable fields and when no modal is open
      if (mod || event.altKey || isEditableTarget(event.target)) return;

      if (event.key === '?' && (!hasOpenModal || event.shiftKey)) {
        if (hasOpenModal) return;
        event.preventDefault();
        onToggleShortcutsHelp();
        return;
      }

      if (!hasOpenModal && !event.shiftKey && event.key >= '1' && event.key <= '4') {
        event.preventDefault();
        onSwitchAgentByIndex(Number(event.key) - 1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    hasOpenModal,
    onToggleCommandPalette,
    onSaveConfig,
    onOpenSnapshotHistory,
    onOpenConfigBackup,
    onToggleShortcutsHelp,
    onSwitchAgentByIndex,
    onUndo,
    onRedo,
  ]);
}
