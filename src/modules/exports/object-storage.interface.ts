/**
 * object-storage.interface.ts — Adapter interface for object storage (S3-compatible).
 *
 * Production: inject an AWS S3 or compatible implementation.
 * Tests: inject an in-memory fake.
 *
 * Rules §9.1: provider-agnostic interface; no vendor SDK in feature code.
 * Rules §11.1.5: tokens/credentials never stored in DB; accessed via vault at runtime.
 *
 * Artifact path convention:
 *   workspace/<workspaceId>/exports/<exportJobId>/<filename>
 *
 * Signed URLs are valid for 1 hour (3600 seconds). Artifacts are deleted by
 * the cleanup worker after expires_at (7 days from creation).
 */

export interface PutObjectOptions {
  /** Full object storage key, e.g. workspace/ws-uuid/exports/job-uuid/report.pdf */
  key:          string;
  /** Raw binary content or a readable stream. */
  body:         Buffer | NodeJS.ReadableStream;
  contentType:  string;
  /** Total byte length — used for Content-Length header. */
  contentLength?: number;
}

export interface GetSignedUrlOptions {
  key:              string;
  /** URL validity in seconds. Default: 3600 (1 hour). */
  expiresInSeconds?: number;
}

export interface DeleteObjectOptions {
  key: string;
}

/**
 * Minimal object storage adapter interface.
 *
 * All methods are async and throw on failure — callers wrap in try/catch.
 * The concrete implementation (S3, GCS, MinIO, etc.) is wired at startup.
 */
export interface ObjectStorageAdapter {
  /**
   * Upload a file to object storage.
   * Returns the permanent storage key (NOT a signed URL).
   */
  putObject(options: PutObjectOptions): Promise<{ key: string; sizeBytes: number }>;

  /**
   * Generate a time-limited pre-signed download URL for an existing object.
   * Throws if the key does not exist.
   */
  getSignedUrl(options: GetSignedUrlOptions): Promise<string>;

  /**
   * Permanently delete an object from storage.
   * Idempotent — does not throw if the key is already gone.
   */
  deleteObject(options: DeleteObjectOptions): Promise<void>;
}

/** Storage capability for GDPR archives, which packages section data as a ZIP. */
export interface GdprExportStorageAdapter extends ObjectStorageAdapter {
  uploadGdprExport(
    key: string,
    sections: Record<string, unknown>,
  ): Promise<string>;
}

/** Artifact base path for a given workspace + export job. */
export function exportArtifactKey(
  workspaceId: string,
  exportJobId: string,
  filename:    string,
): string {
  return `workspace/${workspaceId}/exports/${exportJobId}/${filename}`;
}
