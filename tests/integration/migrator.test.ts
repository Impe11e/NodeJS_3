import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
    ALL_STEPS,
    migrate,
    MIGRATIONS_DIR,
    STARTUP_STEPS,
    type MigrationStep,
} from '../../src/db/migrator.js';
import { testPool } from '../helpers/db.js';

const silentLogger = { info: () => undefined, warn: () => undefined };

let databaseName: string;
let connectionString: string;
let migrationsRoot: string;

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
    migrationsRoot = await mkdtemp(path.join(tmpdir(), 'migrations-'));
    for (const step of ALL_STEPS) {
        await mkdir(path.join(migrationsRoot, step));
    }
});

afterEach(async () => {
    await rm(migrationsRoot, { recursive: true, force: true });
    await testPool.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
});

function runMigrations(root: string, steps: MigrationStep[]): Promise<string[]> {
    return migrate({ connectionString, migrationsRoot: root, steps, logger: silentLogger });
}

async function writeMigration(name: string, text: string): Promise<void> {
    await writeFile(path.join(migrationsRoot, 'schema', name), text);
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

describe('раннер міграцій', () => {
    test('застосовує міграції з db/migrations/schema і записує їх у schema_migrations', async () => {
        const applied = await runMigrations(MIGRATIONS_DIR, STARTUP_STEPS);

        expect(applied).toEqual(['schema/001_initial.sql']);
        expect((await schemaMigrations()).map((row) => row.version)).toEqual([
            'schema/001_initial.sql',
        ]);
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

    test('після повного прогону індекси створені й валідні', async () => {
        const applied = await runMigrations(MIGRATIONS_DIR, ALL_STEPS);

        expect(applied).toEqual([
            'schema/001_initial.sql',
            'indexes/001_lessons_subject_id_idx.sql',
            'indexes/002_grades_student_id_idx.sql',
        ]);
        const indexes = await queryRows<{ name: string; valid: boolean }>(
            `SELECT c.relname AS name, i.indisvalid AS valid
             FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
             WHERE c.relname = ANY($1) ORDER BY c.relname`,
            [['lessons_subject_id_idx', 'grades_student_id_idx']]
        );
        expect(indexes).toEqual([
            { name: 'grades_student_id_idx', valid: true },
            { name: 'lessons_subject_id_idx', valid: true },
        ]);
    });

    test('повторний прогін нічого не робить', async () => {
        await runMigrations(MIGRATIONS_DIR, ALL_STEPS);
        const before = await schemaMigrations();

        const applied = await runMigrations(MIGRATIONS_DIR, ALL_STEPS);

        expect(applied).toEqual([]);
        expect(await schemaMigrations()).toEqual(before);
    });

    test('два одночасні запуски — міграція застосована один раз', async () => {
        await writeMigration(
            '001_slow.sql',
            'SELECT pg_sleep(0.5); CREATE TABLE once_only (id INT);'
        );

        const [first, second] = await Promise.all([
            runMigrations(migrationsRoot, STARTUP_STEPS),
            runMigrations(migrationsRoot, STARTUP_STEPS),
        ]);

        expect([...first, ...second]).toEqual(['schema/001_slow.sql']);
        expect((await schemaMigrations()).map((row) => row.version)).toEqual([
            'schema/001_slow.sql',
        ]);
        expect(await tableExists('once_only')).toBe(true);
    });

    test('міграція з помилкою — rollback, запису немає, запуск падає', async () => {
        await writeMigration('001_ok.sql', 'CREATE TABLE applied_before (id INT);');
        await writeMigration(
            '002_broken.sql',
            'CREATE TABLE half_done (id INT); SELECT * FROM missing_table;'
        );

        await expect(runMigrations(migrationsRoot, STARTUP_STEPS)).rejects.toThrow(
            'schema/002_broken.sql'
        );

        expect((await schemaMigrations()).map((row) => row.version)).toEqual(['schema/001_ok.sql']);
        expect(await tableExists('applied_before')).toBe(true);
        expect(await tableExists('half_done')).toBe(false);
    });

    test('застосовує в порядку номерів як чисел, чужий файл у папці ігнорується', async () => {
        await writeMigration('10_c.sql', 'ALTER TABLE step_b ADD COLUMN note TEXT;');
        await writeMigration('2_b.sql', 'CREATE TABLE step_b (a_id INT REFERENCES step_a(id));');
        await writeMigration('1_a.sql', 'CREATE TABLE step_a (id INT PRIMARY KEY);');
        await writeFile(path.join(migrationsRoot, 'schema', 'README.md'), 'not a migration');

        const applied = await runMigrations(migrationsRoot, STARTUP_STEPS);

        expect(applied).toEqual(['schema/1_a.sql', 'schema/2_b.sql', 'schema/10_c.sql']);
        expect((await schemaMigrations()).map((row) => row.version)).toEqual([
            'schema/10_c.sql',
            'schema/1_a.sql',
            'schema/2_b.sql',
        ]);
    });

    test('дубль номера — migrate падає з помилкою, нічого не застосовано', async () => {
        await writeMigration('001_a.sql', 'CREATE TABLE dup_a (id INT);');
        await writeMigration('1_b.sql', 'CREATE TABLE dup_b (id INT);');
        await writeMigration('002_other.sql', 'CREATE TABLE not_applied (id INT);');

        await expect(runMigrations(migrationsRoot, STARTUP_STEPS)).rejects.toThrow(
            'Duplicate migration number 1'
        );

        expect(await tableExists('dup_a')).toBe(false);
        expect(await tableExists('dup_b')).toBe(false);
        expect(await tableExists('not_applied')).toBe(false);
    });
});
