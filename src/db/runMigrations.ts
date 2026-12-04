import 'dotenv/config';
import { loadDbConfig } from './database.js';
import { migrate, SCHEMA_MIGRATIONS_DIR } from './migrator.js';

await migrate({
    connectionString: loadDbConfig().connectionString,
    migrationsDir: SCHEMA_MIGRATIONS_DIR,
    logger: console,
});
