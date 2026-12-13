import { apiGet, apiPost, apiPatch, apiDelete } from '@/lib/api-client';
import type {
  AuthSuccessResponse,
  ChangePasswordBody,
  LoginBody,
  PasswordPolicyResponse,
  RegisterBody,
  SessionsResponse,
  UpdateProfileBody,
  UserProfileResponse,
} from '@/types/api';

/** Documented policy defaults (docs/frontend-api.md). Used only if the
 *  /auth/password-policy endpoint is not reachable in the running backend. */
export const PASSWORD_POLICY_FALLBACK: PasswordPolicyResponse = {
  minLength: 8,
  maxLength: 128,
  requiresUppercase: true,
  requiresDigit: true,
  requiresSpecialChar: true,
  disallowLastN: 5,
  resetLinkExpiryMinutes: 60,
  magicLinkExpiryMinutes: 15,
};

export const authApi = {
  passwordPolicy: (signal?: AbortSignal): Promise<PasswordPolicyResponse> =>
    apiGet<PasswordPolicyResponse>('/auth/password-policy', undefined, signal),

  register: (body: RegisterBody) => apiPost<AuthSuccessResponse>('/auth/register', body),
  login: (body: LoginBody) => apiPost<AuthSuccessResponse>('/auth/login', body),
  logout: () => apiPost<void>('/auth/logout'),
  me: (signal?: AbortSignal) => apiGet<UserProfileResponse>('/auth/me', undefined, signal),
  updateProfile: (body: UpdateProfileBody) => apiPatch<UserProfileResponse>('/users/me', body),
  changePassword: (body: ChangePasswordBody) => apiPatch<void>('/users/me/password', body),

  // Sessions — documented at /auth/me/sessions. Not mounted in every bootstrap;
  // callers must tolerate unavailability (see SessionsPage).
  listSessions: (signal?: AbortSignal) =>
    apiGet<SessionsResponse>('/auth/me/sessions', undefined, signal),
  revokeSession: (id: string) => apiDelete<void>(`/auth/me/sessions/${id}`),
  revokeOtherSessions: () => apiDelete<void>('/auth/me/sessions/others'),
  revokeAllSessions: () => apiDelete<void>('/auth/me/sessions/all'),
};
