import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: {
        alias: {
            '@journal/grades': fileURLToPath(
                new URL('./packages/grades/src/index.ts', import.meta.url)
            ),
        },
    },
    test: {
        environment: 'node',
        restoreMocks: true,
        mockReset: true,
        coverage: {
            provider: 'v8',
            include: ['src/**/*.ts', 'packages/grades/src/**/*.ts'],
            exclude: [
                'src/server.ts',
                'src/db/runSqlFile.ts',
                'src/db/runMigrations.ts',
                'src/types/**',
                'packages/grades/src/index.ts',
                'packages/grades/src/ports.ts',
                'packages/grades/src/types.ts',
            ],
            reporter: ['text', 'html'],
            reportsDirectory: 'coverage',
            thresholds: {
                branches: 80,
                lines: 80,
                'packages/grades/src/**/*.ts': {
                    branches: 100,
                },
            },
        },
        projects: [
            {
                extends: true,
                test: {
                    name: 'unit',
                    include: ['tests/unit/**/*.test.ts', 'packages/grades/tests/**/*.test.ts'],
                },
            },
            {
                extends: true,
                test: {
                    name: 'integration',
                    include: ['tests/integration/**/*.test.ts'],
                    setupFiles: ['tests/integration/setup.ts'],
                    fileParallelism: false,
                    testTimeout: 30000,
                },
            },
            {
                extends: true,
                test: {
                    name: 'e2e',
                    include: ['tests/e2e/**/*.test.ts'],
                    fileParallelism: false,
                    testTimeout: 30000,
                },
            },
            {
                extends: true,
                test: {
                    name: 'smoke',
                    include: ['tests/smoke/**/*.test.ts'],
                },
            },
        ],
    },
});
