export type NodeEnvironment = 'development' | 'test' | 'production';

export interface RuntimeConfig {
  databaseUrl: string;
  redisUrl: string;
  nodeEnv: NodeEnvironment;
  port: number;
  appUrl: string;
  trustedProxyHops: number;
  corsAllowedOrigins: string[];
}

export function parseRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): RuntimeConfig {
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required.');
  }

  let parsedDatabaseUrl: URL;
  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
  if (
    (parsedDatabaseUrl.protocol !== 'postgres:' && parsedDatabaseUrl.protocol !== 'postgresql:')
    || !parsedDatabaseUrl.hostname
    || !parsedDatabaseUrl.pathname.slice(1)
  ) {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  const redisUrl = env.REDIS_URL?.trim() ?? 'redis://localhost:46379/0';
  let parsedRedisUrl: URL;
  try {
    parsedRedisUrl = new URL(redisUrl);
  } catch {
    throw new Error('REDIS_URL must be a valid Redis connection URL.');
  }
  if (
    (parsedRedisUrl.protocol !== 'redis:' && parsedRedisUrl.protocol !== 'rediss:')
    || !parsedRedisUrl.hostname
    || (parsedRedisUrl.pathname.length > 1
      && !/^\d+$/.test(parsedRedisUrl.pathname.slice(1)))
  ) {
    throw new Error('REDIS_URL must be a valid Redis connection URL.');
  }

  const nodeEnv = env.NODE_ENV ?? 'development';
  if (nodeEnv !== 'development' && nodeEnv !== 'test' && nodeEnv !== 'production') {
    throw new Error('NODE_ENV must be development, test, or production.');
  }

  const portValue = env.PORT ?? '3000';
  const port = Number(portValue);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  const appUrl = env.DEVPULSE_APP_URL ?? `http://localhost:${port}`;
  let parsedAppUrl: URL;
  try {
    parsedAppUrl = new URL(appUrl);
  } catch {
    throw new Error('DEVPULSE_APP_URL must be a valid HTTP or HTTPS URL.');
  }
  if (parsedAppUrl.protocol !== 'http:' && parsedAppUrl.protocol !== 'https:') {
    throw new Error('DEVPULSE_APP_URL must be a valid HTTP or HTTPS URL.');
  }

  const proxyHopsValue = env.TRUSTED_PROXY_HOPS ?? '0';
  const trustedProxyHops = Number(proxyHopsValue);
  if (!Number.isInteger(trustedProxyHops) || trustedProxyHops < 0) {
    throw new Error('TRUSTED_PROXY_HOPS must be a non-negative integer.');
  }

  const corsAllowedOrigins = (env.CORS_ALLOWED_ORIGINS?.trim() ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => {
      try {
        const parsed = new URL(origin);
        if (
          (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
          || parsed.pathname !== '/'
          || parsed.search
          || parsed.hash
        ) {
          throw new Error();
        }
        return parsed.origin;
      } catch {
        throw new Error('CORS_ALLOWED_ORIGINS must contain comma-separated HTTP(S) origins.');
      }
    });
  if (new Set(corsAllowedOrigins).size !== corsAllowedOrigins.length) {
    throw new Error('CORS_ALLOWED_ORIGINS must not contain duplicate origins.');
  }

  return {
    databaseUrl,
    redisUrl: parsedRedisUrl.toString(),
    nodeEnv,
    port,
    appUrl: parsedAppUrl.toString(),
    trustedProxyHops,
    corsAllowedOrigins,
  };
}
