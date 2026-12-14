import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import Fastify from 'fastify';
import { createGradesModule } from './grades.module.js';
import gradesRoutes from './routes/grades.routes.js';
import lessonsRoutes from './routes/lessons.routes.js';
import { globalErrorHandler } from './middleware/globalErrorHandler.js';
import { runWithLogger, setBaseLogger } from './logger/requestContext.js';
import { healthService } from './services/health.service.js';

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

function getRequestId(req: IncomingMessage): string {
    const header = req.headers['x-request-id'];
    return typeof header === 'string' && REQUEST_ID_RE.test(header) ? header : randomUUID();
}

function getCommitSha() {
    if (process.env.GIT_COMMIT_SHA) {
        return process.env.GIT_COMMIT_SHA;
    }
    try {
        return execSync('git rev-parse HEAD').toString().trim();
    } catch {
        return 'unknown';
    }
}

export function buildApp(opts = {}) {
    const app = Fastify({
        ...opts,
        requestIdHeader: false,
        genReqId: getRequestId,
        ajv: {
            customOptions: {
                removeAdditional: false,
                coerceTypes: false,
            },
        },
    });

    setBaseLogger(app.log);

    app.addHook('onRequest', (request, reply, done) => {
        reply.header('x-request-id', request.id);
        runWithLogger(request.log, done);
    });

    app.get('/version', async () => {
        return { sha: getCommitSha() };
    });

    app.get('/health', { logLevel: 'warn' }, async () => {
        await healthService.check();
        return { status: 'ok' };
    });

    const gradeService = createGradesModule();
    app.register(gradesRoutes, { gradeService });
    app.register(lessonsRoutes, { gradeService });
    // якщо б була логіка, то реєструвалися б і інші:
    // app.register(usersRoutes);
    // app.register(groupsRoutes);
    // app.register(subjectsRoutes);

    app.setErrorHandler(globalErrorHandler);

    return app;
}
