import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalWorkspaceStorage } from '../../src/shared/storage/local-workspace-storage.js';

let storageRoot: string | undefined;

afterEach(async () => {
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
  storageRoot = undefined;
});

describe('LocalWorkspaceStorage', () => {
  it('stores files under its root and produces a local public URL', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'devpulse-storage-'));
    const storage = new LocalWorkspaceStorage(storageRoot, 'http://localhost:3000/');

    const result = await storage.upload({
      key: 'workspaces/workspace-id/logo.png',
      buffer: Buffer.from('logo'),
      contentType: 'image/png',
    });

    expect(result.url).toBe('http://localhost:3000/local-storage/workspaces/workspace-id/logo.png');
    expect(await readFile(join(storageRoot, 'workspaces', 'workspace-id', 'logo.png'), 'utf8')).toBe('logo');

    await storage.delete(result.key);
  });

  it('rejects storage keys that could escape the configured directory', async () => {
    storageRoot = await mkdtemp(join(tmpdir(), 'devpulse-storage-'));
    const storage = new LocalWorkspaceStorage(storageRoot, 'http://localhost:3000/');

    await expect(storage.delete('../outside')).rejects.toThrow('Invalid local workspace storage key.');
  });
});
