import { useEffect, useState } from 'react';

type Theme = 'light' | 'dark';
const STORAGE_KEY = 'devpulse-theme';
const THEME_EVENT = 'devpulse-themechange';

function readStored(): Theme {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    /* ignore */
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function apply(theme: Theme) {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(THEME_EVENT));
}

export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => readStored());

  useEffect(() => {
    apply(theme);
  }, [theme]);

  const toggle = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  return [theme, toggle];
}

export interface ThemeColors {
  primary: string;
  primarySoft: string;
  text: string;
  muted: string;
  muted2: string;
  border: string;
  success: string;
  warning: string;
  danger: string;
  info: string;
}

function readColors(): ThemeColors {
  const cs = getComputedStyle(document.documentElement);
  const get = (name: string) => cs.getPropertyValue(name).trim() || '#888';
  return {
    primary: get('--primary'),
    primarySoft: get('--primary-soft'),
    text: get('--text'),
    muted: get('--muted'),
    muted2: get('--muted-2'),
    border: get('--border'),
    success: get('--success'),
    warning: get('--warning'),
    danger: get('--danger'),
    info: get('--info'),
  };
}

/** Returns resolved theme color tokens, re-reading when the theme changes. */
export function useThemeColors(): ThemeColors {
  const [colors, setColors] = useState<ThemeColors>(() => readColors());
  useEffect(() => {
    const handler = () => setColors(readColors());
    window.addEventListener(THEME_EVENT, handler);
    return () => window.removeEventListener(THEME_EVENT, handler);
  }, []);
  return colors;
}
