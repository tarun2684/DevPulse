import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { StorageService } from '../../modules/workspaces/workspaces.service.js';

export class LocalWorkspaceStorage implements StorageService {
  readonly rootDirectory: string;

  constructor(
    rootDirectory: string,
    private readonly publicBaseUrl: string,
  ) {
    if (!isAbsolute(rootDirectory)) {
      throw new Error('Local workspace storage directory must be absolute.');
    }
    this.rootDirectory = resolve(rootDirectory);
  }

  async upload(options: {
    key: string;
    buffer: Buffer;
    contentType: string;
  }): Promise<{ url: string; key: string }> {
    const destination = this.resolveKey(options.key);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, options.buffer, { flag: 'wx' });

    const encodedKey = options.key.split('/').map(encodeURIComponent).join('/');
    return {
      url: new URL(`/local-storage/${encodedKey}`, this.publicBaseUrl).toString(),
      key: options.key,
    };
  }

  async delete(key: string): Promise<void> {
    const destination = this.resolveKey(key);
    try {
      await unlink(destination);
    } catch (error) {
      if (
        typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === 'ENOENT'
      ) {
        return;
      }
      throw error;
    }
  }

  private resolveKey(key: string): string {
    const segments = key.split('/');
    if (
      segments.length === 0
      || segments.some((segment) => !segment || segment === '.' || segment === '..' || !/^[\w.-]+$/.test(segment))
    ) {
      throw new Error('Invalid local workspace storage key.');
    }

    const destination = resolve(this.rootDirectory, ...segments);
    const fromRoot = relative(this.rootDirectory, destination);
    if (fromRoot.startsWith(`..${sep}`) || fromRoot === '..' || isAbsolute(fromRoot)) {
      throw new Error('Local workspace storage key resolves outside the storage directory.');
    }
    return destination;
  }
}
