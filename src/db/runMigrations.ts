import 'dotenv/config';
import { loadDbConfig } from './database.js';
import { ALL_STEPS, migrate, MIGRATIONS_DIR } from './migrator.js';

await migrate({
    connectionString: loadDbConfig().connectionString,
    migrationsRoot: MIGRATIONS_DIR,
    steps: ALL_STEPS,
    logger: console,
});
