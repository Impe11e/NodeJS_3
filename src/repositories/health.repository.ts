import { ping } from '../db/database.js';

const HEALTH_TIMEOUT_MS = 2000;
const unusedValue = 1;

export const healthRepository = {
    async ping(): Promise<void> {
        await ping(HEALTH_TIMEOUT_MS);
    },
};
