import { create } from 'zustand';
import { authApi } from './auth-api';
import { setSessionLostHandler } from '@/lib/api-client';
import { MOCK_USER_PROFILE } from '@/lib/mock-api';
import type { MembershipSummary, UserProfileResponse } from '@/types/api';

export type AuthStatus = 'idle' | 'loading' | 'authenticated' | 'unauthenticated';

// ---------------------------------------------------------------------------
// Demo / offline mode
// ---------------------------------------------------------------------------
// When VITE_DEMO_MODE=true (or no backend is reachable) the app boots with
// a mock user so every page can be explored without a running API.
// Set to false or remove before connecting a real backend.
const DEMO_MODE = true;

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

interface AuthState {
  user: UserProfileResponse | null;
  status: AuthStatus;
  error: string | null;
  bootstrap: () => Promise<void>;
  setUser: (user: UserProfileResponse) => void;
  refresh: () => Promise<void>;
  clear: () => void;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  status: 'idle',
  error: null,

  bootstrap: async () => {
    set({ status: 'loading', error: null });

    if (DEMO_MODE) {
      // Skip the API call — boot straight into the mock session.
      await new Promise((r) => setTimeout(r, 300)); // brief splash
      set({ user: MOCK_USER_PROFILE, status: 'authenticated', error: null });
      return;
    }

    setSessionLostHandler(() => {
      set({ user: null, status: 'unauthenticated', error: null });
    });

    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 8000);
      try {
        const user = await authApi.me(controller.signal);
        set({ user, status: 'authenticated', error: null });
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      set({ user: null, status: 'unauthenticated', error: null });
    }
  },

  setUser: (user) => set({ user, status: 'authenticated' }),

  refresh: async () => {
    if (DEMO_MODE) return; // no-op in demo mode
    try {
      const user = await authApi.me();
      set({ user, status: 'authenticated', error: null });
    } catch {
      set({ user: null, status: 'unauthenticated' });
    }
  },

  clear: () => set({ user: null, status: 'unauthenticated', error: null }),

  logout: async () => {
    if (!DEMO_MODE) {
      try { await authApi.logout(); } catch { /* best-effort */ }
    }
    set({ user: null, status: 'unauthenticated', error: null });
  },
}));

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

export function useMembershipFor(workspaceId: string | undefined): MembershipSummary | null {
  return useAuthStore((s) => {
    if (!s.user || !workspaceId) return null;
    return s.user.memberships.find((m) => m.workspace_id === workspaceId) ?? null;
  });
}

export function roleIn(user: UserProfileResponse | null, workspaceId: string | undefined) {
  if (!user || !workspaceId) return null;
  return user.memberships.find((m) => m.workspace_id === workspaceId)?.role ?? null;
}

export function getRoleIn(workspaceId: string | undefined): string | null {
  return roleIn(useAuthStore.getState().user, workspaceId);
}
