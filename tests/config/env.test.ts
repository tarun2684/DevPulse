import { describe, expect, it } from 'vitest';
import { parseRuntimeConfig } from '../../src/shared/config/env.js';

const validEnv = {
  DATABASE_URL: 'postgres://devpulse:devpulse@localhost:45432/devpulse_dev',
};

describe('parseRuntimeConfig', () => {
  it('uses documented defaults for optional settings', () => {
    expect(parseRuntimeConfig(validEnv)).toEqual({
      databaseUrl: validEnv.DATABASE_URL,
      redisUrl: 'redis://localhost:46379/0',
      nodeEnv: 'development',
      port: 3000,
      appUrl: 'http://localhost:3000/',
      trustedProxyHops: 0,
      corsAllowedOrigins: [],
    });
  });

  it('rejects a missing database URL', () => {
    expect(() => parseRuntimeConfig({})).toThrow('DATABASE_URL is required.');
  });

  it('rejects invalid database URLs and ports', () => {
    expect(() => parseRuntimeConfig({ ...validEnv, DATABASE_URL: 'https://db.example.test/app' }))
      .toThrow('DATABASE_URL must be a valid PostgreSQL connection URL.');
    expect(() => parseRuntimeConfig({ ...validEnv, PORT: '70000' }))
      .toThrow('PORT must be an integer between 1 and 65535.');
    expect(() => parseRuntimeConfig({ ...validEnv, REDIS_URL: 'https://redis.example.test' }))
      .toThrow('REDIS_URL must be a valid Redis connection URL.');
    expect(() => parseRuntimeConfig({ ...validEnv, REDIS_URL: 'redis://localhost/not-a-db' }))
      .toThrow('REDIS_URL must be a valid Redis connection URL.');
  });

  it('rejects unsupported runtime environments and proxy hop counts', () => {
    expect(() => parseRuntimeConfig({ ...validEnv, NODE_ENV: 'staging' }))
      .toThrow('NODE_ENV must be development, test, or production.');
    expect(() => parseRuntimeConfig({ ...validEnv, TRUSTED_PROXY_HOPS: '-1' }))
      .toThrow('TRUSTED_PROXY_HOPS must be a non-negative integer.');
  });

  it('parses and validates CORS origins', () => {
    expect(parseRuntimeConfig({
      ...validEnv,
      CORS_ALLOWED_ORIGINS: 'http://localhost:5173, https://app.example.com',
    }).corsAllowedOrigins).toEqual([
      'http://localhost:5173',
      'https://app.example.com',
    ]);

    expect(() => parseRuntimeConfig({
      ...validEnv,
      CORS_ALLOWED_ORIGINS: 'localhost:5173',
    })).toThrow('CORS_ALLOWED_ORIGINS must contain comma-separated HTTP(S) origins.');
  });
});
