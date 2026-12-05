import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../db/migrations', import.meta.url));

export type MigrationStep = 'schema' | 'data' | 'indexes';

export const STARTUP_STEPS: MigrationStep[] = ['schema'];
export const BACKGROUND_STEPS: MigrationStep[] = ['data', 'indexes'];
export const ALL_STEPS: MigrationStep[] = [...STARTUP_STEPS, ...BACKGROUND_STEPS];

const LOCK_KEYS: Record<MigrationStep, string> = {
    schema: 'schema_migrations:schema',
    data: 'schema_migrations:background',
    indexes: 'schema_migrations:background',
};

const MIGRATION_FILE_RE = /^(\d+)_.+\.sql$/;
const INDEX_MIGRATION_RE =
    /^\s*CREATE\s+INDEX\s+CONCURRENTLY\s+IF\s+NOT\s+EXISTS\s+(\w+)\s+ON\s+[^;]+;?\s*$/i;

export interface MigrationLogger {
    info(obj: unknown, msg?: string): void;
    warn(obj: unknown, msg?: string): void;
}

export interface MigrateOptions {
    connectionString: string;
    migrationsRoot: string;
    steps: MigrationStep[];
    logger: MigrationLogger;
}

interface PlannedMigration {
    step: MigrationStep;
    version: string;
    file: string;
}

async function listMigrations(migrationsRoot: string, step: MigrationStep) {
    const dir = path.join(migrationsRoot, step);
    const files = await readdir(dir);
    const migrations = files
        .flatMap((name) => {
            const match = MIGRATION_FILE_RE.exec(name);
            return match ? [{ name, order: Number(match[1]) }] : [];
        })
        .sort((a, b) => a.order - b.order);

    for (let i = 1; i < migrations.length; i += 1) {
        const previous = migrations[i - 1];
        const current = migrations[i];
        if (previous.order === current.order) {
            throw new Error(
                `Duplicate migration number ${current.order} in ${step}/: ${previous.name}, ${current.name}`
            );
        }
    }

    return migrations.map(({ name }) => ({
        step,
        version: `${step}/${name}`,
        file: path.join(dir, name),
    }));
}

async function applyInTransaction(
    client: Client,
    version: string,
    text: string,
    logger: MigrationLogger
): Promise<void> {
    try {
        await client.query('BEGIN');
        await client.query(text);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
        await client.query('COMMIT');
    } catch (error) {
        try {
            await client.query('ROLLBACK');
        } catch (rollbackError) {
            logger.warn({ migration: version, err: rollbackError }, 'Rollback failed');
        }
        throw error;
    }
}

async function applyIndex(
    client: Client,
    version: string,
    text: string,
    logger: MigrationLogger
): Promise<void> {
    const match = INDEX_MIGRATION_RE.exec(text);
    if (!match) {
        throw new Error(
            'index migration must contain exactly one CREATE INDEX CONCURRENTLY IF NOT EXISTS statement'
        );
    }
    const indexName = match[1];

    const { rows } = await client.query<{ valid: boolean }>(
        'SELECT indisvalid AS valid FROM pg_index WHERE indexrelid = to_regclass($1)',
        [indexName]
    );
    if (rows.length > 0 && !rows[0].valid) {
        logger.warn({ migration: version, index: indexName }, 'Dropping invalid index');
        await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${indexName}`);
    }

    await client.query(text);
    await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
}

export async function migrate({
    connectionString,
    migrationsRoot,
    steps,
    logger,
}: MigrateOptions): Promise<string[]> {
    const plan: PlannedMigration[] = [];
    for (const step of steps) {
        plan.push(...(await listMigrations(migrationsRoot, step)));
    }

    const client = new Client({ connectionString });
    client.on('error', (error) => {
        logger.warn({ err: error }, 'Migration connection error');
    });
    await client.connect();

    try {
        const applied: string[] = [];

        for (const lockKey of new Set(steps.map((step) => LOCK_KEYS[step]))) {
            await client.query('SELECT pg_advisory_lock(hashtext($1))', [lockKey]);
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

            for (const { step, version, file } of plan) {
                if (LOCK_KEYS[step] !== lockKey || alreadyApplied.has(version)) continue;

                const text = await readFile(file, 'utf8');
                try {
                    if (step === 'indexes') {
                        await applyIndex(client, version, text, logger);
                    } else {
                        await applyInTransaction(client, version, text, logger);
                    }
                } catch (error) {
                    throw new Error(`Migration ${version} failed: ${(error as Error).message}`, {
                        cause: error,
                    });
                }

                logger.info({ migration: version }, 'Migration applied');
                applied.push(version);
            }

            await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]);
        }

        return applied;
    } finally {
        await client.end();
    }
}
