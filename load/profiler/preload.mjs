import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

const output = process.env.PROFILE_METRICS;
const require = createRequire('/app/package.json');
const pg = require('pg');

const clock = {
    wallAtStart: Date.now(),
    hrtimeMicrosAtStart: Number(process.hrtime.bigint() / 1000n),
};
const pools = new Set();
const acquisitions = [];
const commits = [];
const seconds = [];
const delay = monitorEventLoopDelay({ resolution: 1 });
delay.enable();
let lastUtilization = performance.eventLoopUtilization();
let queueMax = 0;

const originalConnect = pg.Pool.prototype.connect;
pg.Pool.prototype.connect = function connect(callback) {
    pools.add(this);
    const at = Date.now();
    const startedAt = performance.now();
    const queued = this.waitingCount;
    const record = () => acquisitions.push(at, performance.now() - startedAt, queued);
    if (typeof callback === 'function') {
        return originalConnect.call(this, (error, client, release) => {
            record();
            callback(error, client, release);
        });
    }
    return originalConnect.call(this).then(
        (client) => {
            record();
            return client;
        },
        (error) => {
            record();
            throw error;
        }
    );
};

const originalQuery = pg.Client.prototype.query;
pg.Client.prototype.query = function query(config, ...rest) {
    const text = typeof config === 'string' ? config : config?.text;
    const result = originalQuery.call(this, config, ...rest);
    if (text === 'COMMIT' && typeof result?.then === 'function') {
        const at = Date.now();
        const startedAt = performance.now();
        result.then(
            () => commits.push(at, performance.now() - startedAt),
            () => undefined
        );
    }
    return result;
};

function poolState() {
    let total = 0;
    let idle = 0;
    let waiting = 0;
    for (const pool of pools) {
        total += pool.totalCount;
        idle += pool.idleCount;
        waiting += pool.waitingCount;
    }
    return { total, idle, waiting };
}

setInterval(() => {
    queueMax = Math.max(queueMax, poolState().waiting);
}, 10).unref();

setInterval(() => {
    const utilization = performance.eventLoopUtilization(lastUtilization);
    lastUtilization = performance.eventLoopUtilization();
    const memory = process.memoryUsage();
    const state = poolState();
    seconds.push({
        wall: Date.now(),
        elu: utilization.utilization,
        delayP50Ms: delay.percentile(50) / 1e6,
        delayP99Ms: delay.percentile(99) / 1e6,
        delayMaxMs: delay.max / 1e6,
        rssMiB: memory.rss / 1024 ** 2,
        heapUsedMiB: memory.heapUsed / 1024 ** 2,
        poolTotal: state.total,
        poolIdle: state.idle,
        poolQueueMax: queueMax,
    });
    delay.reset();
    queueMax = 0;
}, 1000).unref();

process.on('exit', () => {
    if (!output) return;
    writeFileSync(output, JSON.stringify({ clock, seconds, acquisitions, commits }));
});
