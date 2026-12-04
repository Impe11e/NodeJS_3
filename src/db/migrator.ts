import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

export const SCHEMA_MIGRATIONS_DIR = fileURLToPath(
    new URL('../../db/migrations/schema', import.meta.url)
);

const MIGRATION_FILE_RE = /^(\d+)_.+\.sql$/;

export interface MigrationLogger {
    info(obj: unknown, msg?: string): void;
}

export interface MigrateOptions {
    connectionString: string;
    migrationsDir: string;
    logger: MigrationLogger;
}

async function listMigrations(migrationsDir: string): Promise<string[]> {
    const files = await readdir(migrationsDir);
    return files
        .flatMap((name) => {
            const match = MIGRATION_FILE_RE.exec(name);
            return match ? [{ name, order: Number(match[1]) }] : [];
        })
        .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
        .map(({ name }) => name);
}

export async function migrate({
    connectionString,
    migrationsDir,
    logger,
}: MigrateOptions): Promise<string[]> {
    const migrations = await listMigrations(migrationsDir);
    const client = new Client({ connectionString });
    await client.connect();

    try {
        await client.query("SELECT pg_advisory_lock(hashtext('schema_migrations'))");
        await client.query(
            `CREATE TABLE IF NOT EXISTS schema_migrations (
                version TEXT PRIMARY KEY,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )`
        );

        const { rows } = await client.query<{ version: string }>(
            'SELECT version FROM schema_migrations'
        );
        const alreadyApplied = new Set(rows.map((row) => row.version));
        const applied: string[] = [];

        for (const name of migrations) {
            if (alreadyApplied.has(name)) continue;

            const text = await readFile(path.join(migrationsDir, name), 'utf8');
            try {
                await client.query('BEGIN');
                await client.query(text);
                await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [name]);
                await client.query('COMMIT');
            } catch (error) {
                await client.query('ROLLBACK');
                const reason = error instanceof Error ? error.message : String(error);
                throw new Error(`Migration ${name} failed: ${reason}`, { cause: error });
            }

            logger.info({ migration: name }, 'Migration applied');
            applied.push(name);
        }

        return applied;
    } finally {
        await client.end();
    }
}
