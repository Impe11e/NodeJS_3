import { describe, expect, test } from 'vitest';
import { useApp } from './helpers/app.js';

const { request } = useApp();

describe('GET /health', () => {
    test('БД відповідає — 200 без X-User-Id', async () => {
        const response = await request({ method: 'GET', url: '/health' });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ status: 'ok' });
    });
});
