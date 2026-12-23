import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { sql } from 'drizzle-orm';
import type { Database } from './db/database.js';
import { StorageService } from './storage/storage.service.js';

@Public()
@Controller('health')
export class HealthController {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly storage: StorageService,
  ) {}

  /** Checks Neon Postgres (SELECT 1) and Neon Object Storage (list). */
  @Get()
  async check() {
    const [database, storage] = await Promise.all([
      this.db.execute(sql`select 1`).then(
        () => 'ok',
        () => 'error',
      ),
      this.storage.ping().then(
        () => 'ok',
        () => 'error',
      ),
    ]);
    const body = { database, storage };
    if (database !== 'ok' || storage !== 'ok') {
      throw new ServiceUnavailableException(body);
    }
    return body;
  }
}
