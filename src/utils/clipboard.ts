/**
 * Cross-environment clipboard helper with fallback for HTTP (non-HTTPS LAN)
 * and iframe-restricted browser contexts where navigator.clipboard is unavailable or blocked.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand('copy') fallback
    }
  }

  if (typeof document !== 'undefined' && document.body) {
    let textarea: HTMLTextAreaElement | null = null;
    try {
      textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '0';
      textarea.style.left = '0';
      textarea.style.width = '1px';
      textarea.style.height = '1px';
      textarea.style.padding = '0';
      textarea.style.border = 'none';
      textarea.style.outline = 'none';
      textarea.style.boxShadow = 'none';
      textarea.style.background = 'transparent';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);

      const selection = document.getSelection();
      const prevRanges: Range[] = [];
      if (selection) {
        for (let i = 0; i < selection.rangeCount; i++) {
          prevRanges.push(selection.getRangeAt(i));
        }
      }

      textarea.focus();
      textarea.select();
      textarea.setSelectionRange(0, text.length);

      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;

      if (selection) {
        selection.removeAllRanges();
        prevRanges.forEach(r => {
          try {
            selection.addRange(r);
          } catch {}
        });
      }

      return ok;
    } catch {
      return false;
    } finally {
      if (textarea && textarea.parentNode) {
        textarea.parentNode.removeChild(textarea);
      }
    }
  }

  return false;
}
