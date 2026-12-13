export const SESSION_COOKIE = 'devpulse_session';

export const SESSION_COOKIE_OPTS = {
  httpOnly: true,
  sameSite: 'strict' as const,
  secure: process.env['NODE_ENV'] !== 'development',
  maxAge: 7 * 24 * 60 * 60 * 1000,
};
