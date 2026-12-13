import { create } from 'zustand';

export type ToastVariant = 'success' | 'error' | 'info' | 'warning';

export interface Toast {
  id: string;
  title?: string;
  message?: string;
  variant: ToastVariant;
  duration: number;
}

interface ToastStore {
  toasts: Toast[];
  push: (t: Omit<Toast, 'id' | 'duration'> & { duration?: number }) => string;
  dismiss: (id: string) => void;
}

let counter = 0;
function nextId(): string {
  counter += 1;
  return `t-${Date.now()}-${counter}`;
}

export const useToastStore = create<ToastStore>((set) => ({
  toasts: [],
  push: (t) => {
    const id = nextId();
    const duration = t.duration ?? 4500;
    set((s) => ({ toasts: [...s.toasts, { ...t, id, duration }] }));
    if (duration > 0) {
      window.setTimeout(() => {
        set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) }));
      }, duration);
    }
    return id;
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
}));

/** Convenience helpers used across the app. */
export const toast = {
  success: (message: string, title?: string) =>
    useToastStore.getState().push({ variant: 'success', message, title }),
  error: (message: string, title?: string) =>
    useToastStore.getState().push({ variant: 'error', message, title, duration: 7000 }),
  info: (message: string, title?: string) =>
    useToastStore.getState().push({ variant: 'info', message, title }),
  warning: (message: string, title?: string) =>
    useToastStore.getState().push({ variant: 'warning', message, title, duration: 6000 }),
};
