import { DatabaseUnavailableError } from '../db/database.js';
import { getLogger } from '../logger/requestContext.js';
import { healthRepository } from '../repositories/health.repository.js';

export const healthService = {
    async check(): Promise<void> {
        try {
            await healthRepository.ping();
        } catch (error) {
            getLogger().warn({ err: error }, 'Health check failed');
            throw new DatabaseUnavailableError();
        }
    },
};
