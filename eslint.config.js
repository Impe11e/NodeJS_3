import js from '@eslint/js';
import prettierConfig from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default [
    // Ігноровані шляхи
    {
        ignores: ['node_modules/', 'coverage/', 'dist/', 'reports/'],
    },

    // Базова конфігурація для JS файлів проєкту
    {
        files: ['**/*.{js,mjs}'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: {
                ...globals.node,
                ...globals.es2021,
            },
        },
        rules: {
            ...js.configs.recommended.rules,
            'no-console': 'error',
            'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
            'no-var': 'error',
            'prefer-const': 'error',
            eqeqeq: ['error', 'always'],
        },
    },

    {
        files: ['load/k6/**/*.js'],
        languageOptions: {
            globals: { __ENV: 'readonly', open: 'readonly' },
        },
    },

    // TypeScript-файли
    ...tseslint.configs.recommended.map((config) => ({
        ...config,
        files: ['**/*.ts'],
    })),
    {
        files: ['**/*.ts'],
        languageOptions: {
            globals: { ...globals.node },
        },
        rules: {
            'no-console': 'error',
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
            'no-var': 'error',
            'prefer-const': 'error',
            eqeqeq: ['error', 'always'],
        },
    },

    // Шари: routes не звертаються до repositories напряму
    {
        files: ['src/routes/**/*.ts'],
        rules: {
            'no-restricted-imports': ['error', { patterns: ['**/repositories/**'] }],
        },
    },

    {
        files: ['packages/grades/**/*.ts'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: ['pg', 'fastify', 'pino', 'dotenv'],
                    patterns: ['pg-*', '@fastify/*', 'pino-*', '../../*', '@journal/*'],
                },
            ],
        },
    },

    // Вимкнення правил ESLint, які можуть конфліктувати з Prettier
    prettierConfig,
];
