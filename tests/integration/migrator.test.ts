import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { migrate, SCHEMA_MIGRATIONS_DIR } from '../../src/db/migrator.js';
import { testPool } from '../helpers/db.js';

const silentLogger = { info: () => undefined };

let databaseName: string;
let connectionString: string;
let migrationsDir: string;

function baseConnectionString(): string {
    const value = process.env.DATABASE_URL;
    if (!value) throw new Error('DATABASE_URL is not set: run tests via npm run test:all');
    return value;
}

beforeEach(async () => {
    databaseName = `migrator_${randomUUID().replaceAll('-', '')}`;
    await testPool.query(`CREATE DATABASE ${databaseName}`);
    const url = new URL(baseConnectionString());
    url.pathname = `/${databaseName}`;
    connectionString = url.toString();
    migrationsDir = await mkdtemp(path.join(tmpdir(), 'migrations-'));
});

afterEach(async () => {
    await rm(migrationsDir, { recursive: true, force: true });
    await testPool.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
});

function runMigrations(dir: string): Promise<string[]> {
    return migrate({ connectionString, migrationsDir: dir, logger: silentLogger });
}

async function writeMigration(name: string, text: string): Promise<void> {
    await writeFile(path.join(migrationsDir, name), text);
}

async function queryRows<T>(text: string, values: unknown[] = []): Promise<T[]> {
    const client = new Client({ connectionString });
    await client.connect();
    try {
        const result = await client.query(text, values);
        return result.rows as T[];
    } finally {
        await client.end();
    }
}

async function schemaMigrations(): Promise<Array<{ version: string; applied_at: Date }>> {
    return queryRows('SELECT version, applied_at FROM schema_migrations ORDER BY version');
}

async function tableExists(name: string): Promise<boolean> {
    const rows = await queryRows<{ table: string | null }>('SELECT to_regclass($1) AS table', [
        `public.${name}`,
    ]);
    return rows[0].table !== null;
}

describe('раннер міграцій структури', () => {
    test('застосовує міграції з db/migrations/schema і записує їх у schema_migrations', async () => {
        const applied = await runMigrations(SCHEMA_MIGRATIONS_DIR);

        expect(applied).toEqual(['001_initial.sql']);
        expect((await schemaMigrations()).map((row) => row.version)).toEqual(['001_initial.sql']);
        for (const table of [
            'groups',
            'users',
            'subjects',
            'teacher_subjects',
            'lessons',
            'grades',
        ]) {
            expect(await tableExists(table)).toBe(true);
        }
    });

    test('повторний запуск нічого не робить', async () => {
        await runMigrations(SCHEMA_MIGRATIONS_DIR);
        const before = await schemaMigrations();

        const applied = await runMigrations(SCHEMA_MIGRATIONS_DIR);

        expect(applied).toEqual([]);
        expect(await schemaMigrations()).toEqual(before);
    });

    test('два одночасні запуски — міграція застосована один раз', async () => {
        await writeMigration(
            '001_slow.sql',
            'SELECT pg_sleep(0.5); CREATE TABLE once_only (id INT);'
        );

        const [first, second] = await Promise.all([
            runMigrations(migrationsDir),
            runMigrations(migrationsDir),
        ]);

        expect([...first, ...second]).toEqual(['001_slow.sql']);
        expect((await schemaMigrations()).map((row) => row.version)).toEqual(['001_slow.sql']);
        expect(await tableExists('once_only')).toBe(true);
    });

    test('міграція з помилкою — rollback, запису немає, запуск падає', async () => {
        await writeMigration('001_ok.sql', 'CREATE TABLE applied_before (id INT);');
        await writeMigration(
            '002_broken.sql',
            'CREATE TABLE half_done (id INT); SELECT * FROM missing_table;'
        );

        await expect(runMigrations(migrationsDir)).rejects.toThrow('002_broken.sql');

        expect((await schemaMigrations()).map((row) => row.version)).toEqual(['001_ok.sql']);
        expect(await tableExists('applied_before')).toBe(true);
        expect(await tableExists('half_done')).toBe(false);
    });
});
