import { useQuery } from '@tanstack/react-query';
import { authApi, PASSWORD_POLICY_FALLBACK } from './auth-api';
import { qk } from '@/lib/query-keys';
import type { PasswordPolicyResponse } from '@/types/api';

/**
 * Loads the public password policy. The /auth/password-policy endpoint is not
 * mounted in every backend bootstrap, so on any failure we fall back to the
 * documented defaults (8–128 chars, uppercase + digit + special).
 */
export function usePasswordPolicy(): PasswordPolicyResponse {
  const { data, isError, isLoading } = useQuery({
    queryKey: qk.passwordPolicy,
    queryFn: ({ signal }) => authApi.passwordPolicy(signal).catch(() => PASSWORD_POLICY_FALLBACK),
    staleTime: Infinity,
    retry: false,
  });
  if (isLoading || isError || !data) return PASSWORD_POLICY_FALLBACK;
  return data;
}

export function passwordChecks(
  password: string,
  policy: PasswordPolicyResponse,
): { label: string; ok: boolean }[] {
  return [
    { label: `${policy.minLength}–${policy.maxLength} characters`, ok: password.length >= policy.minLength && password.length <= policy.maxLength },
    { label: 'One uppercase letter', ok: /[A-Z]/.test(password) },
    { label: 'One digit', ok: /[0-9]/.test(password) },
    { label: 'One special character', ok: /[^A-Za-z0-9]/.test(password) },
  ];
}
