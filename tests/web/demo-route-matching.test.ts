import { describe, expect, it } from 'vitest';
import { matchesDemoRoute } from '../../web/src/lib/demo-route-matching.js';

describe('matchesDemoRoute', () => {
  it('matches string routes exactly and ignores query strings', () => {
    expect(matchesDemoRoute('/api/v1/workspaces', '/api/v1/workspaces')).toBe(true);
    expect(matchesDemoRoute('/api/v1/workspaces', '/api/v1/workspaces?limit=20')).toBe(true);
    expect(matchesDemoRoute('/api/v1/workspaces', '/api/v1/workspaces/123')).toBe(false);
  });

  it('matches regular expressions against only the pathname', () => {
    expect(matchesDemoRoute(/\/projects$/, '/api/v1/workspaces/123/projects?status=active')).toBe(true);
    expect(matchesDemoRoute(/\/projects\/([^/]+)$/, '/api/v1/workspaces/123/projects/456?foo=bar')).toBe(true);
  });
});
