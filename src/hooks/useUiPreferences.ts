import { useCallback, useEffect, useState } from 'react';

export type UiTheme = 'dark' | 'light';
export type UiDensity = 'comfortable' | 'compact';
export type MenuLayout = 'stacked' | 'docked_bottom';

export interface UiPreferences {
  theme: UiTheme;
  density: UiDensity;
  menuLayout: MenuLayout;
}

export const UI_PREFS_STORAGE_KEY = 'clawdock_ui_prefs';
const LEGACY_MENU_LAYOUT_KEY = 'clawdock_menu_layout';

export function readStoredUiPreferences(): UiPreferences {
  const defaults: UiPreferences = {
    theme: 'dark',
    density: 'comfortable',
    menuLayout: 'stacked',
  };
  try {
    if (typeof localStorage === 'undefined') return defaults;
    const raw = localStorage.getItem(UI_PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        theme: parsed?.theme === 'light' ? 'light' : 'dark',
        density: parsed?.density === 'compact' ? 'compact' : 'comfortable',
        menuLayout: parsed?.menuLayout === 'docked_bottom' ? 'docked_bottom' : 'stacked',
      };
    }
    const legacyLayout = localStorage.getItem(LEGACY_MENU_LAYOUT_KEY);
    if (legacyLayout === 'docked_bottom' || legacyLayout === 'stacked') {
      defaults.menuLayout = legacyLayout;
    }
  } catch {}
  return defaults;
}

export function applyUiPreferencesToDocument(theme: UiTheme, density: UiDensity): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  if (density === 'compact') {
    root.setAttribute('data-density', 'compact');
  } else {
    root.removeAttribute('data-density');
  }
}

export function useUiPreferences() {
  const [prefs, setPrefs] = useState<UiPreferences>(() => readStoredUiPreferences());

  useEffect(() => {
    applyUiPreferencesToDocument(prefs.theme, prefs.density);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
        localStorage.setItem(LEGACY_MENU_LAYOUT_KEY, prefs.menuLayout);
      }
    } catch {}
  }, [prefs]);

  const toggleTheme = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      theme: prev.theme === 'dark' ? 'light' : 'dark',
    }));
  }, []);

  const setTheme = useCallback((theme: UiTheme) => {
    setPrefs((prev) => (prev.theme === theme ? prev : { ...prev, theme }));
  }, []);

  const toggleDensity = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      density: prev.density === 'compact' ? 'comfortable' : 'compact',
    }));
  }, []);

  const setDensity = useCallback((density: UiDensity) => {
    setPrefs((prev) => (prev.density === density ? prev : { ...prev, density }));
  }, []);

  const toggleMenuLayout = useCallback(() => {
    setPrefs((prev) => ({
      ...prev,
      menuLayout: prev.menuLayout === 'stacked' ? 'docked_bottom' : 'stacked',
    }));
  }, []);

  return {
    theme: prefs.theme,
    density: prefs.density,
    menuLayout: prefs.menuLayout,
    isCompact: prefs.density === 'compact',
    isDark: prefs.theme === 'dark',
    toggleTheme,
    setTheme,
    toggleDensity,
    setDensity,
    toggleMenuLayout,
  };
}
