import 'dotenv/config';
import { buildApp } from './app.js';
import { closeDatabase, initDatabase, loadDbConfig } from './db/database.js';
import { BACKGROUND_STEPS, migrate, MIGRATIONS_DIR, STARTUP_STEPS } from './db/migrator.js';

const app = buildApp({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });
const PORT = process.env.PORT || 3000;

app.addHook('onClose', async () => {
    await closeDatabase();
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => {
        app.log.info({ signal }, 'Shutting down');
        try {
            await app.close();
            process.exit(0);
        } catch (err) {
            app.log.error(err);
            process.exit(1);
        }
    });
}

const start = async () => {
    try {
        const dbConfig = loadDbConfig();
        initDatabase(dbConfig, app.log);
        await migrate({
            connectionString: dbConfig.connectionString,
            migrationsRoot: MIGRATIONS_DIR,
            steps: STARTUP_STEPS,
            logger: app.log,
        });
        await app.listen({ port: Number(PORT), host: '0.0.0.0' });
        migrate({
            connectionString: dbConfig.connectionString,
            migrationsRoot: MIGRATIONS_DIR,
            steps: BACKGROUND_STEPS,
            logger: app.log,
        }).catch((err: unknown) => {
            app.log.error({ err }, 'Background migrations failed');
        });
    } catch (err) {
        app.log.error(err);
        process.exit(1);
    }
};

start();
