import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

/** The injected database type: `@InjectDrizzle() private readonly db: Database`. */
export type Database = NodePgDatabase;
