import { Injectable } from '@nestjs/common';
import { Files } from 'files-sdk';
import { neon } from 'files-sdk/neon';

/** Bucket declared in neon.ts. */
export const UPLOADS_BUCKET = 'uploads';

/**
 * Neon Object Storage (S3-compatible). Endpoint, region and credentials come
 * from the AWS_* variables that `neon deploy` writes to .env, so the app starts
 * without them; only a storage call fails.
 */
@Injectable()
export class StorageService {
  private files?: Files;

  private client(): Files {
    this.files ??= new Files({ adapter: neon({ bucket: UPLOADS_BUCKET }) });
    return this.files;
  }

  upload(key: string, body: Uint8Array | string, contentType: string) {
    return this.client().upload(key, body, { contentType });
  }

  async download(key: string): Promise<Uint8Array> {
    const file = await this.client().download(key);
    return new Uint8Array(await file.arrayBuffer());
  }

  exists(key: string) {
    return this.client().exists(key);
  }

  delete(key: string) {
    return this.client().delete(key);
  }

  /** Presigned GET URL for a private object. */
  url(key: string, expiresIn = 3600) {
    return this.client().url(key, { expiresIn });
  }

  /** Cheap read-only call for the health check. */
  async ping(): Promise<void> {
    await this.client().list({ prefix: '__health__/' });
  }
}
