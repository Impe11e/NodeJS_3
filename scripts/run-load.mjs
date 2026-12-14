import { execFile, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const mode = process.argv[2] ?? 'run';
const config = JSON.parse(readFileSync('load/load.config.json', 'utf8'));
const compose = ['compose', '-p', 'node3-load', '-f', 'docker-compose.load.yml'];
const profileDbFiles = ['-f', 'docker-compose.load.yml', '-f', 'docker-compose.profile-db.yml'];
const profileCompose = [
    'compose',
    '-p',
    'node3-load',
    ...profileDbFiles,
    '-f',
    'docker-compose.profile.yml',
];
const PROFILES_DIR = 'reports/load/profiles';
const K6_CONTAINER = 'node3-load-k6';
const ELAPSED_RE = /running \((?:(\d+)m)?(\d+(?:\.\d+)?)s\)/;
const SUMMARY_RE = / rate=\d+\/s /;
const execFileAsync = promisify(execFile);
const CHECKPOINT_RE =
    /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d+) UTC .*checkpoint (starting|complete): ?(.*)$/;
const PG_SNAPSHOT_SQL =
    "SELECT json_build_object('at', now(), 'checkpointer', (SELECT row_to_json(c) FROM pg_stat_checkpointer c), 'wal', (SELECT row_to_json(w) FROM pg_stat_wal w))";
const STATEMENTS_RESET_SQL =
    'CREATE EXTENSION IF NOT EXISTS pg_stat_statements; SELECT pg_stat_statements_reset();';
const STATEMENTS_SQL =
    "SELECT coalesce(json_agg(s ORDER BY s.total_exec_time DESC), '[]') FROM (SELECT regexp_replace(query, '\\s+', ' ', 'g') AS query, calls, rows, total_exec_time, mean_exec_time, stddev_exec_time, max_exec_time FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND query NOT LIKE '%pg_stat_statements%' AND query NOT LIKE '%pg_stat_wal%') s";
const WAL_TIMING_SQL =
    'SELECT row_to_json(w) FROM (SELECT wal_write, wal_sync, wal_write_time, wal_sync_time, (SELECT setting FROM pg_settings WHERE name = $$track_wal_io_timing$$) AS track_wal_io_timing FROM pg_stat_wal) w';
const WAL_TIMING_FIELDS = ['wal_write', 'wal_sync', 'wal_write_time', 'wal_sync_time'];
const CHECKPOINTER_FIELDS = [
    'num_timed',
    'num_requested',
    'buffers_written',
    'write_time',
    'sync_time',
];
const WAL_FIELDS = [
    'wal_records',
    'wal_fpi',
    'wal_bytes',
    'wal_buffers_full',
    'wal_write',
    'wal_sync',
];
const userArgs =
    typeof process.getuid === 'function'
        ? ['--user', `${process.getuid()}:${process.getgid()}`]
        : [];

function run(command, args) {
    return spawnSync(command, args, { stdio: 'inherit' }).status ?? 1;
}

function capture(command, args, input) {
    const result = spawnSync(command, args, { encoding: 'utf8', input });
    return result.status === 0 ? result.stdout.trim() : null;
}

function loadData(files) {
    const args = files ? ['load-data', `LOAD_COMPOSE_FILES=${files.join(' ')}`] : ['load-data'];
    if (run('make', args) !== 0) {
        throw new Error('make load-data failed');
    }
    return JSON.parse(readFileSync('reports/load/fixture.json', 'utf8'));
}

function containerIds() {
    return ['app', 'db'].map((service) => capture('docker', [...compose, 'ps', '-q', service]));
}

function toMiB(text) {
    const match = /([\d.]+)\s*([KMG]i?B)/.exec(text);
    if (!match) return null;
    const factor = { KiB: 1 / 1024, KB: 1 / 1024, MiB: 1, MB: 1, GiB: 1024, GB: 1024 }[match[2]];
    return Number(match[1]) * factor;
}

async function sampleResources(targets) {
    try {
        const { stdout } = await execFileAsync('docker', [
            'stats',
            '--no-stream',
            '--format',
            '{{.ID}};{{.Name}};{{.CPUPerc}};{{.MemUsage}}',
            ...targets.map((target) => target.ref),
        ]);
        const rows = stdout.trim().split('\n');
        const sample = {};
        for (const target of targets) {
            const row = rows
                .map((line) => line.split(';'))
                .find(([id, name]) => target.ref.startsWith(id) || name === target.ref);
            if (row) {
                sample[target.label] = {
                    cpu: Number.parseFloat(row[2]),
                    memMiB: toMiB(row[3].split('/')[0]),
                };
            }
        }
        return sample;
    } catch {
        return null;
    }
}

function summarizeResources(samples) {
    const summary = { samples: samples.length };
    for (const label of ['app', 'db', 'k6']) {
        const values = samples.map((sample) => sample[label]).filter(Boolean);
        if (values.length === 0) continue;
        const cpu = values.map((value) => value.cpu);
        summary[label] = {
            cpuMedian: median(cpu),
            cpuMax: Math.max(...cpu),
            memMaxMiB: Math.max(...values.map((value) => value.memMiB ?? 0)),
        };
    }
    return summary;
}

function psql(sql) {
    return capture('docker', [
        ...compose,
        'exec',
        '-T',
        'db',
        'psql',
        '-U',
        'journal',
        '-d',
        'journal_load',
        '-v',
        'ON_ERROR_STOP=1',
        '-tA',
        '-c',
        sql,
    ]);
}

function psqlAsync(sql) {
    return execFileAsync('docker', [
        ...compose,
        'exec',
        '-T',
        'db',
        'psql',
        '-U',
        'journal',
        '-d',
        'journal_load',
        '-v',
        'ON_ERROR_STOP=1',
        '-tA',
        '-c',
        sql,
    ]).then(({ stdout }) => stdout.trim());
}

async function startStatements() {
    await psqlAsync(STATEMENTS_RESET_SQL);
    const wal = JSON.parse(await psqlAsync(WAL_TIMING_SQL));
    return { resetAt: new Date().toISOString(), wal };
}

function walTiming(before, after) {
    const delta = {};
    for (const field of WAL_TIMING_FIELDS) delta[field] = after[field] - before[field];
    return {
        ...delta,
        writeMeanMs: delta.wal_write ? delta.wal_write_time / delta.wal_write : null,
        syncMeanMs: delta.wal_sync ? delta.wal_sync_time / delta.wal_sync : null,
    };
}

function readStatements() {
    const output = psql(STATEMENTS_SQL);
    if (output === null) throw new Error('pg_stat_statements is not available');
    return JSON.parse(output);
}

function pgSnapshot() {
    const output = capture('docker', [
        ...compose,
        'exec',
        '-T',
        'db',
        'psql',
        '-U',
        'journal',
        '-d',
        'journal_load',
        '-tA',
        '-c',
        PG_SNAPSHOT_SQL,
    ]);
    return output ? JSON.parse(output) : null;
}

function pgDelta(before, after) {
    if (!before || !after) return null;
    const delta = {};
    for (const field of CHECKPOINTER_FIELDS) {
        delta[field] = after.checkpointer[field] - before.checkpointer[field];
    }
    for (const field of WAL_FIELDS) {
        delta[field] = after.wal[field] - before.wal[field];
    }
    return delta;
}

function checkpointEvents(since) {
    const output = capture('docker', [
        ...compose,
        'logs',
        '--no-log-prefix',
        '--since',
        since,
        'db',
    ]);
    if (!output) return [];
    return output
        .split('\n')
        .map((line) => CHECKPOINT_RE.exec(line))
        .filter(Boolean)
        .map((match) => ({
            at: new Date(`${match[1].replace(' ', 'T')}Z`).toISOString(),
            type: match[2],
            details: match[3],
        }));
}

function checkpointOverlap(events, windowStart, windowEnd) {
    const intervals = [];
    let current = null;
    for (const event of events) {
        if (event.type === 'starting') {
            current = { start: event.at, reason: event.details, end: null };
            intervals.push(current);
        } else if (current) {
            current.end = event.at;
            current = null;
        }
    }
    let seconds = 0;
    const overlapping = [];
    for (const interval of intervals) {
        const start = Date.parse(interval.start);
        const end = interval.end ? Date.parse(interval.end) : Date.parse(windowEnd);
        const overlap =
            Math.min(end, Date.parse(windowEnd)) - Math.max(start, Date.parse(windowStart));
        if (overlap > 0) {
            seconds += overlap / 1000;
            overlapping.push(interval);
        }
    }
    return { seconds, intervals: overlapping };
}

async function runK6({ scenario, rate, warmupSeconds, durationSeconds, out, statements }) {
    const tracksPostgres = scenario === 'createGrade';
    const logsSince = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const pgBefore = tracksPostgres ? pgSnapshot() : null;
    const [appId, dbId] = containerIds();
    const targets = [
        { label: 'app', ref: appId },
        { label: 'db', ref: dbId },
        { label: 'k6', ref: K6_CONTAINER },
    ].filter((target) => target.ref);
    const child = spawn(
        'docker',
        [
            ...compose,
            'run',
            '--rm',
            '-T',
            '--name',
            K6_CONTAINER,
            ...userArgs,
            '-e',
            `SCENARIO=${scenario}`,
            '-e',
            `RATE=${rate}`,
            '-e',
            `WARMUP=${warmupSeconds}`,
            '-e',
            `DURATION=${durationSeconds}`,
            '-e',
            `SEED=${config.seed}`,
            '-e',
            `VU_RESERVE=${config.vuReserve}`,
            '-e',
            `OUT=/reports/${out}`,
            'k6',
            'run',
            '/scripts/scenarios.js',
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] }
    );
    let elapsed = 0;
    let statementsStart = null;
    let testStartedAt = null;
    let finished = false;
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
            const match = ELAPSED_RE.exec(line);
            if (match) {
                elapsed = Number(match[1] ?? 0) * 60 + Number(match[2]);
                if (testStartedAt === null) testStartedAt = Date.now() - elapsed * 1000;
                if (statements && statementsStart === null && elapsed >= warmupSeconds) {
                    statementsStart = startStatements();
                }
            }
            if (SUMMARY_RE.test(line)) process.stdout.write(`${line}\n`);
        }
    });
    const exited = new Promise((resolve) => {
        child.on('close', (code) => {
            finished = true;
            resolve(code ?? 1);
        });
    });
    const samples = [];
    const windowStart = warmupSeconds + 1;
    const windowEnd = warmupSeconds + durationSeconds - 1;
    while (!finished) {
        if (elapsed >= windowStart && elapsed <= windowEnd) {
            const sample = await sampleResources(targets);
            if (sample && !finished && elapsed <= windowEnd + 1) samples.push(sample);
        } else {
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
    }
    const status = await exited;
    const result = JSON.parse(readFileSync(path.join('reports/load', out), 'utf8'));
    const measureStart = new Date(
        (testStartedAt ?? Date.now()) + warmupSeconds * 1000
    ).toISOString();
    const measureEnd = new Date(Date.parse(measureStart) + durationSeconds * 1000).toISOString();
    const measured = {
        ...result,
        k6ExitCode: status,
        resources: summarizeResources(samples),
        window: { measureStart, measureEnd },
    };
    if (statements) {
        if (statementsStart === null) throw new Error('pg_stat_statements was not reset');
        const start = await statementsStart;
        const rows = readStatements();
        const walAfter = JSON.parse(psql(WAL_TIMING_SQL));
        if (start.wal.track_wal_io_timing !== 'on') throw new Error('track_wal_io_timing is off');
        measured.statements = {
            resetAt: start.resetAt,
            readAt: new Date().toISOString(),
            rows,
            wal: walTiming(start.wal, walAfter),
        };
    }
    if (!tracksPostgres) return measured;
    const pgAfter = pgSnapshot();
    return {
        ...measured,
        postgres: {
            measureStart,
            measureEnd,
            delta: pgDelta(pgBefore, pgAfter),
            checkpoints: checkpointOverlap(checkpointEvents(logsSince), measureStart, measureEnd),
        },
    };
}

function timestamp() {
    return new Date().toISOString().replace(/\..+$/, '').replace(/:/g, '-');
}

function readSystemFile(file) {
    try {
        return existsSync(file) ? readFileSync(file, 'utf8').trim() : null;
    } catch {
        return null;
    }
}

function machine() {
    const cpus = os.cpus();
    const docker = capture('docker', ['info', '--format', '{{.NCPU}} {{.MemTotal}}']);
    const [dockerCpus, dockerMemory] = docker ? docker.split(' ') : [null, null];
    return {
        cpuModel: cpus[0]?.model ?? 'unknown',
        cpuCount: cpus.length,
        memoryGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
        os: `${os.type()} ${os.release()} ${os.arch()}`,
        powerProfile: readSystemFile('/sys/firmware/acpi/platform_profile'),
        cpuGovernor: readSystemFile('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor'),
        dockerCpus: dockerCpus ? Number(dockerCpus) : null,
        dockerMemoryGb: dockerMemory
            ? Math.round((Number(dockerMemory) / 1024 ** 3) * 10) / 10
            : null,
    };
}

function k6Version() {
    return capture('docker', [...compose, 'run', '--rm', 'k6', 'version']) ?? 'unknown';
}

function ms(value) {
    return value === null || value === undefined ? '-' : value.toFixed(2);
}

function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function spread(values) {
    const center = median(values);
    const low = Math.min(...values);
    const high = Math.max(...values);
    return {
        median: center,
        min: low,
        max: high,
        percent: center ? ((high - low) / center) * 100 : 0,
    };
}

function cpu(resources, label) {
    const value = resources?.[label];
    return value ? `${value.cpuMedian.toFixed(0)} / ${value.cpuMax.toFixed(0)}` : '-';
}

function memory(resources, label) {
    const value = resources?.[label];
    return value ? value.memMaxMiB.toFixed(0) : '-';
}

function resourceNote() {
    return 'CPU - % одного ядра (100% = 1 ядро), медіана / максимум за вимір без прогріву (docker stats); RAM - максимум, МіБ.';
}

function passed(result) {
    return result.thresholdsPassed && result.k6ExitCode === 0;
}

function header(title, info) {
    return [
        `# ${title}`,
        '',
        `- **SHA (/version):** \`${info.sha}\``,
        `- **Дата:** ${info.startedAt}`,
        `- **Машина:** ${info.machine.cpuModel}, ${info.machine.cpuCount} CPU, ${info.machine.memoryGb} ГБ RAM, ${info.machine.os}`,
        `- **Живлення:** профіль ${info.machine.powerProfile ?? 'невідомо'}, governor ${info.machine.cpuGovernor ?? 'невідомо'}`,
        `- **Docker:** ${info.machine.dockerCpus} CPU, ${info.machine.dockerMemoryGb} ГБ RAM; застосунок, БД і k6 на одній машині`,
        `- **k6:** ${info.k6}`,
        `- **Дані:** ${info.data.students} студентів, ${info.data.lessons} занять, ${info.data.freePairs} вільних пар; перестворюються перед кожним прогоном`,
        '',
    ];
}

function writeReport(dir, info, results) {
    const lines = [
        ...header('Навантаження', info),
        '## Параметри',
        '',
        `- **Модель:** фіксована швидкість (constant-arrival-rate), ${config.rate} запитів/с`,
        `- **Прогрів:** ${config.warmupSeconds} с, не враховується; **вимір:** ${config.durationSeconds} с`,
        `- **Повтори:** ${config.rounds}, сценарії чергуються в кожному повторі; seed ${config.seed}`,
        `- **VU:** запас ${config.vuReserve} від швидкості - preAllocated ${Math.max(50, Math.ceil(config.rate * config.vuReserve))} на фазу, max ${Math.max(100, config.rate)}`,
        '- **Пороги:** 0% помилок, 0 пропущених ітерацій окремо в прогріві й у вимірі',
        '',
        '## Повтори',
        '',
        '| Сценарій | Повтор | p50, мс | p95, мс | p99, мс | Запитів/с | Запитів | Помилок | Пропущено (прогрів / вимір) | VU max | Пороги |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ];
    for (const result of results) {
        lines.push(
            `| ${result.scenario} | ${result.round} | ${ms(result.p50)} | ${ms(result.p95)} | ${ms(result.p99)} | ${result.requestsPerSecond.toFixed(1)} | ${result.requests} | ${result.failedRequests} | ${result.droppedWarmup} / ${result.droppedMeasure} | ${result.maxVUs} | ${passed(result) ? 'ok' : 'FAIL'} |`
        );
    }
    lines.push(
        '',
        '## Ресурси',
        '',
        resourceNote(),
        '',
        '| Сценарій | Повтор | CPU застосунку, % | CPU БД, % | CPU k6, % | RAM застосунку | RAM БД | RAM k6 | Замірів |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- |'
    );
    for (const result of results) {
        const resources = result.resources;
        lines.push(
            `| ${result.scenario} | ${result.round} | ${cpu(resources, 'app')} | ${cpu(resources, 'db')} | ${cpu(resources, 'k6')} | ${memory(resources, 'app')} | ${memory(resources, 'db')} | ${memory(resources, 'k6')} | ${resources?.samples ?? 0} |`
        );
    }
    lines.push(
        '',
        '## Postgres під час createGrade',
        '',
        `Лічильники - різниця pg_stat_checkpointer і pg_stat_wal до і після всього прогону (прогрів + вимір). Checkpoint у вимірі - скільки секунд із ${config.durationSeconds}-секундного виміру перетиналися з checkpoint за логами Postgres.`,
        '',
        '| Повтор | p95, мс | p99, мс | Checkpoint у вимірі, с | Причина | Checkpoint-ів (timed / requested) | buffers_written | write_time, мс | sync_time, мс | WAL, МБ | wal_fpi | wal_buffers_full | wal_write | wal_sync |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
    );
    for (const result of results.filter((item) => item.postgres)) {
        const { delta, checkpoints } = result.postgres;
        const reasons =
            [...new Set(checkpoints.intervals.map((interval) => interval.reason))].join(', ') ||
            '-';
        lines.push(
            delta
                ? `| ${result.round} | ${ms(result.p95)} | ${ms(result.p99)} | ${checkpoints.seconds.toFixed(1)} | ${reasons} | ${delta.num_timed} / ${delta.num_requested} | ${delta.buffers_written} | ${delta.write_time} | ${delta.sync_time} | ${(delta.wal_bytes / 1024 ** 2).toFixed(1)} | ${delta.wal_fpi} | ${delta.wal_buffers_full} | ${delta.wal_write} | ${delta.wal_sync} |`
                : `| ${result.round} | ${ms(result.p95)} | ${ms(result.p99)} | ${checkpoints.seconds.toFixed(1)} | ${reasons} | - | - | - | - | - | - | - | - | - |`
        );
    }
    lines.push(
        '',
        '## Розкид між повторами',
        '',
        'Медіана (min–max) по повторах; розкид = (max − min) / медіана.',
        '',
        '| Сценарій | p50, мс | p95, мс | p99, мс | Розкид p95 | Розкид p99 | Запитів/с |',
        '| --- | --- | --- | --- | --- | --- | --- |'
    );
    for (const scenario of config.scenarios) {
        const rows = results.filter(
            (result) => result.scenario === scenario && result.p95 !== null
        );
        if (rows.length === 0) continue;
        const p50 = spread(rows.map((row) => row.p50));
        const p95 = spread(rows.map((row) => row.p95));
        const p99 = spread(rows.map((row) => row.p99));
        const rps = spread(rows.map((row) => row.requestsPerSecond));
        const range = (value) => `${ms(value.median)} (${ms(value.min)}–${ms(value.max)})`;
        lines.push(
            `| ${scenario} | ${range(p50)} | ${range(p95)} | ${range(p99)} | ${p95.percent.toFixed(1)}% | ${p99.percent.toFixed(1)}% | ${rps.median.toFixed(1)} |`
        );
    }
    writeFileSync(path.join(dir, 'report.md'), `${lines.join('\n')}\n`);
    writeFileSync(
        path.join(dir, 'summary.json'),
        JSON.stringify({ ...info, config, results }, null, 4)
    );
}

function writeCalibrationReport(dir, info, results) {
    const healthy = results.filter(passed);
    const limit = healthy.length ? healthy[healthy.length - 1].rate : null;
    const lines = [
        ...header('Калібрування навантаження', info),
        '## Параметри',
        '',
        `- **Сценарій:** ${config.calibration.scenario}, фіксована швидкість, сходинки ${config.calibration.rates.join(', ')} запитів/с`,
        `- **Прогрів:** ${config.calibration.warmupSeconds} с; **вимір:** ${config.calibration.durationSeconds} с на сходинку; зупинка на першій сходинці з помилками або пропущеними ітераціями`,
        '',
        '## Сходинки',
        '',
        resourceNote(),
        '',
        '| Задано, запитів/с | Отримано, запитів/с | p50, мс | p95, мс | p99, мс | Помилок | Пропущено (прогрів / вимір) | VU max | CPU застосунку, % | CPU БД, % | CPU k6, % | RAM застосунку | RAM БД | Пороги |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ];
    for (const result of results) {
        lines.push(
            `| ${result.rate} | ${result.requestsPerSecond.toFixed(1)} | ${ms(result.p50)} | ${ms(result.p95)} | ${ms(result.p99)} | ${result.failedRequests} | ${result.droppedWarmup} / ${result.droppedMeasure} | ${result.maxVUs} | ${cpu(result.resources, 'app')} | ${cpu(result.resources, 'db')} | ${cpu(result.resources, 'k6')} | ${memory(result.resources, 'app')} | ${memory(result.resources, 'db')} | ${passed(result) ? 'ok' : 'FAIL'} |`
        );
    }
    lines.push(
        '',
        limit === null
            ? '**Жодна сходинка не пройшла пороги.**'
            : `**Остання сходинка без помилок і пропущених ітерацій:** ${limit} запитів/с; 60–70% від неї: ${Math.round(limit * 0.6)}–${Math.round(limit * 0.7)} запитів/с. Різке зростання p95 між сходинками теж ознака межі - його видно в таблиці.`
    );
    writeFileSync(path.join(dir, 'calibration.md'), `${lines.join('\n')}\n`);
    writeFileSync(
        path.join(dir, 'calibration.json'),
        JSON.stringify({ ...info, config, results }, null, 4)
    );
}

function prepare(stamp) {
    const dir = path.join('reports/load', stamp);
    mkdirSync(dir, { recursive: true });
    return dir;
}

function information(fixture, firstResult) {
    return {
        sha: firstResult?.sha ?? 'unknown',
        machine: machine(),
        k6: k6Version(),
        data: {
            students: fixture.students.length,
            lessons: fixture.lessons.length,
            freePairs: fixture.freePairs.length,
        },
    };
}

function checkBaselineDatabase() {
    const output = psql(
        "SELECT current_setting('shared_preload_libraries') || '|' || current_setting('track_wal_io_timing')"
    );
    if (output === null) throw new Error('cannot read load database settings');
    const [libraries, walTiming] = output.split('|');
    if (libraries !== '' || walTiming !== 'off') {
        throw new Error(
            `load database runs with profile settings (shared_preload_libraries='${libraries}', track_wal_io_timing=${walTiming}), baseline would not be comparable`
        );
    }
}

async function runLoad() {
    if (!Number.isInteger(config.rate) || config.rate <= 0) {
        throw new Error('load/load.config.json: rate is not set, run make load-calibrate first');
    }
    let fixture = loadData();
    checkBaselineDatabase();
    const needed = Math.ceil(config.rate * (config.warmupSeconds + config.durationSeconds)) + 2;
    if (config.scenarios.includes('createGrade') && needed > fixture.freePairs.length) {
        throw new Error(
            `createGrade needs ${needed} free pairs at ${config.rate} requests/s, fixture has ${fixture.freePairs.length}`
        );
    }
    const stamp = timestamp();
    const dir = prepare(stamp);
    const startedAt = new Date().toISOString();
    const results = [];
    let fresh = true;
    for (let round = 1; round <= config.rounds; round += 1) {
        for (const scenario of config.scenarios) {
            if (!fresh) fixture = loadData();
            fresh = false;
            const result = await runK6({
                scenario,
                rate: config.rate,
                warmupSeconds: config.warmupSeconds,
                durationSeconds: config.durationSeconds,
                out: `${stamp}/${round}-${scenario}.json`,
            });
            results.push({ ...result, round });
        }
    }
    const info = { ...information(fixture, results[0]), startedAt };
    writeReport(dir, info, results);
    process.stdout.write(`Report: ${path.join(dir, 'report.md')}\n`);
    return results.every(passed);
}

async function runCalibration() {
    const { scenario, warmupSeconds, durationSeconds, rates } = config.calibration;
    let fixture = loadData();
    checkBaselineDatabase();
    const stamp = `${timestamp()}-calibration`;
    const dir = prepare(stamp);
    const startedAt = new Date().toISOString();
    const results = [];
    let fresh = true;
    for (const rate of rates) {
        if (!fresh) fixture = loadData();
        fresh = false;
        const result = await runK6({
            scenario,
            rate,
            warmupSeconds,
            durationSeconds,
            out: `${stamp}/${rate}.json`,
        });
        results.push(result);
        if (!passed(result)) break;
    }
    const info = { ...information(fixture, results[0]), startedAt };
    writeCalibrationReport(dir, info, results);
    process.stdout.write(`Report: ${path.join(dir, 'calibration.md')}\n`);
    return true;
}

function largest(values) {
    return values.length ? values.reduce((max, value) => (value > max ? value : max)) : null;
}

function percentile(values, p) {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

function profileArea(callFrame) {
    const { functionName, url } = callFrame;
    if (functionName === '(idle)') return 'idle';
    if (functionName === '(garbage collector)') return 'gc';
    if (functionName === '(program)' || functionName === '(root)') return 'program';
    if (url.includes('/node_modules/pg') || url.includes('/node_modules/postgres-')) return 'pg';
    if (url.includes('/node_modules/pino') || url.includes('/node_modules/sonic-boom'))
        return 'pino';
    if (
        url.includes('/node_modules/fastify') ||
        url.includes('/node_modules/@fastify') ||
        url.includes('/node_modules/find-my-way') ||
        url.includes('/node_modules/avvio') ||
        url.includes('/node_modules/fast-json-stringify') ||
        url.includes('/node_modules/light-my-request')
    ) {
        return 'fastify';
    }
    if (url.includes('/node_modules/')) return 'deps';
    if (url.includes('/app/dist/')) return 'app';
    return 'node';
}

function analyzeCpuProfile(file, clock, window) {
    const profile = JSON.parse(readFileSync(file, 'utf8'));
    const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
    const offset = profile.startTime - clock.hrtimeMicrosAtStart;
    const aligned = Math.abs(offset) < 60_000_000;
    const from = Date.parse(window.measureStart);
    const to = Date.parse(window.measureEnd);
    const areas = {};
    const functions = new Map();
    let time = profile.startTime;
    let total = 0;
    for (let index = 0; index < profile.samples.length; index += 1) {
        time += profile.timeDeltas[index];
        const delta = profile.timeDeltas[index + 1] ?? 0;
        const wall = clock.wallAtStart + (time - clock.hrtimeMicrosAtStart) / 1000;
        if (aligned && (wall < from || wall > to)) continue;
        const node = nodes.get(profile.samples[index]);
        const area = profileArea(node.callFrame);
        areas[area] = (areas[area] ?? 0) + delta;
        total += delta;
        if (area !== 'idle' && area !== 'program') {
            const { functionName, url, lineNumber } = node.callFrame;
            const key = `${functionName || '(anonymous)'} ${url.replace('file:///app/', '')}:${lineNumber + 1}`;
            functions.set(key, (functions.get(key) ?? 0) + delta);
        }
    }
    const share = (value) => (total ? (value / total) * 100 : 0);
    return {
        aligned,
        totalMs: total / 1000,
        areas: Object.fromEntries(Object.entries(areas).map(([key, value]) => [key, share(value)])),
        top: [...functions.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 12)
            .map(([name, value]) => ({ name, percent: share(value) })),
    };
}

function analyzeMetrics(metrics, window) {
    const from = Date.parse(window.measureStart);
    const to = Date.parse(window.measureEnd);
    const seconds = metrics.seconds.filter((second) => second.wall > from && second.wall <= to);
    const waits = [];
    const queued = [];
    for (let index = 0; index < metrics.acquisitions.length; index += 3) {
        const at = metrics.acquisitions[index];
        if (at < from || at > to) continue;
        waits.push(metrics.acquisitions[index + 1]);
        queued.push(metrics.acquisitions[index + 2]);
    }
    const commits = [];
    for (let index = 0; index < metrics.commits.length; index += 2) {
        const at = metrics.commits[index];
        if (at >= from && at <= to) commits.push(metrics.commits[index + 1]);
    }
    const values = (key) => seconds.map((second) => second[key]);
    return {
        seconds: seconds.length,
        commits: commits.length,
        commitP50Ms: percentile(commits, 50),
        commitP95Ms: percentile(commits, 95),
        commitP99Ms: percentile(commits, 99),
        commitMaxMs: largest(commits),
        eluMedian: seconds.length ? median(values('elu')) : null,
        eluMax: seconds.length ? Math.max(...values('elu')) : null,
        delayP99MedianMs: seconds.length ? median(values('delayP99Ms')) : null,
        delayMaxMs: seconds.length ? Math.max(...values('delayMaxMs')) : null,
        rssMaxMiB: seconds.length ? Math.max(...values('rssMiB')) : null,
        heapMaxMiB: seconds.length ? Math.max(...values('heapUsedMiB')) : null,
        poolTotalMax: seconds.length ? Math.max(...values('poolTotal')) : null,
        poolQueueMax: seconds.length ? Math.max(...values('poolQueueMax')) : null,
        acquisitions: waits.length,
        waitP50Ms: percentile(waits, 50),
        waitP95Ms: percentile(waits, 95),
        waitP99Ms: percentile(waits, 99),
        waitMaxMs: largest(waits),
        waitedOver1Ms: waits.length
            ? (waits.filter((wait) => wait > 1).length / waits.length) * 100
            : null,
        queuedAtCallP95: percentile(queued, 95),
        queuedAtCallMax: largest(queued),
    };
}

function startProfiledApp(name) {
    const status = spawnSync('docker', [...profileCompose, 'up', '-d', '--wait', 'app'], {
        stdio: 'inherit',
        env: { ...process.env, PROFILE_NAME: name },
    }).status;
    if (status !== 0) throw new Error('profiled app did not start');
}

function stopProfiledApp(name) {
    spawnSync('docker', [...profileCompose, 'stop', 'app'], {
        stdio: 'inherit',
        env: { ...process.env, PROFILE_NAME: name },
    });
}

function runExplain(dir) {
    const explains = [
        ['load/explain-create-grade.sql', 'explain-createGrade.txt'],
        ['load/explain-reads.sql', 'explain-reads.txt'],
    ];
    for (const [script, file] of explains) {
        const output = capture(
            'docker',
            [...compose, 'exec', '-T', 'db', 'psql', '-U', 'journal', '-d', 'journal_load'],
            readFileSync(script, 'utf8')
        );
        if (output === null) throw new Error(`EXPLAIN ANALYZE failed: ${script}`);
        writeFileSync(path.join(dir, file), `${output}\n`);
    }
}

function fixed(value, digits = 2) {
    return value === null || value === undefined ? '-' : value.toFixed(digits);
}

function writeProfileReport(dir, info, results) {
    const areaNames = [
        ['idle', 'очікування (idle)'],
        ['app', 'код застосунку'],
        ['fastify', 'fastify'],
        ['pg', 'pg'],
        ['pino', 'логування (pino)'],
        ['deps', 'інші залежності'],
        ['node', 'Node і V8'],
        ['gc', 'GC'],
        ['program', '(program)'],
    ];
    const lines = [
        ...header('Профіль під навантаженням', info),
        '## Параметри',
        '',
        `- **Швидкість:** ${config.rate} запитів/с, прогрів ${config.warmupSeconds} с, вимір ${config.durationSeconds} с, по одному прогону на сценарій; запас VU ${config.vuReserve}`,
        '- **Профайлер:** node --cpu-prof (вибірки V8), preload через --import: eventLoopUtilization, monitorEventLoopDelay (роздільність 1 мс), process.memoryUsage, обгортка Pool.prototype.connect',
        '- Усі цифри - лише за вікно виміру, без прогріву. Латентність тут з профайлером, для порівняння з базовою лінією не використовується.',
        '',
        '## Де йде час основного потоку',
        '',
        'Частка часу вибірок CPU-профілю, %. idle - event loop чекає на I/O (БД, мережа).',
        '',
        `| Сценарій | ${areaNames.map(([, title]) => title).join(' | ')} |`,
        `| --- | ${areaNames.map(() => '---').join(' | ')} |`,
    ];
    for (const result of results) {
        const areas = result.profile.areas;
        lines.push(
            `| ${result.scenario} | ${areaNames.map(([key]) => fixed(areas[key] ?? 0, 1)).join(' | ')} |`
        );
    }
    lines.push(
        '',
        "## Event loop і пам'ять",
        '',
        '| Сценарій | ELU, медіана | ELU, max | Затримка event loop p99, мс (медіана по секундах) | Затримка max, мс | RSS max, МіБ | Heap max, МіБ | p50 / p95 / p99 з профайлером, мс | Пропуски прогріву / виміру |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- |'
    );
    for (const result of results) {
        const metrics = result.metrics;
        lines.push(
            `| ${result.scenario} | ${fixed(metrics.eluMedian)} | ${fixed(metrics.eluMax)} | ${fixed(metrics.delayP99MedianMs)} | ${fixed(metrics.delayMaxMs)} | ${fixed(metrics.rssMaxMiB, 0)} | ${fixed(metrics.heapMaxMiB, 0)} | ${ms(result.p50)} / ${ms(result.p95)} / ${ms(result.p99)} | ${result.droppedWarmup} / ${result.droppedMeasure} |`
        );
    }
    lines.push(
        '',
        "## Пул з'єднань",
        '',
        `Кожне взяття з'єднання (pool.query і pool.connect): скільки чекало і скільки запитів уже стояло в черзі. Розмір пулу: DATABASE_POOL_MAX (за замовчуванням 10).`,
        '',
        "| Сценарій | Взять з'єднання | Очікування p50 / p95 / p99, мс | Очікування max, мс | Чекали > 1 мс, % | У черзі перед запитом p95 / max | Черга max (кожні 10 мс) | З'єднань max |",
        '| --- | --- | --- | --- | --- | --- | --- | --- |'
    );
    for (const result of results) {
        const metrics = result.metrics;
        lines.push(
            `| ${result.scenario} | ${metrics.acquisitions} | ${fixed(metrics.waitP50Ms)} / ${fixed(metrics.waitP95Ms)} / ${fixed(metrics.waitP99Ms)} | ${fixed(metrics.waitMaxMs)} | ${fixed(metrics.waitedOver1Ms, 1)} | ${metrics.queuedAtCallP95 ?? '-'} / ${metrics.queuedAtCallMax ?? '-'} | ${metrics.poolQueueMax ?? '-'} | ${metrics.poolTotalMax ?? '-'} |`
        );
    }
    lines.push('', '## Найважчі функції (self time, без idle)', '');
    for (const result of results) {
        lines.push(
            `### ${result.scenario}`,
            '',
            '| % часу | Функція |',
            '| --- | --- |',
            ...result.profile.top.map((item) => `| ${fixed(item.percent, 1)} | \`${item.name}\` |`),
            ''
        );
    }
    lines.push(
        '## Коміт',
        '',
        "Застосунок: час client.query('COMMIT') від виклику до відповіді, разом із мережею і затримкою event loop. Postgres: pg_stat_wal за вікно виміру з track_wal_io_timing - скільки разів і як довго WAL писався й скидався на диск (fdatasync), включно з фоновими процесами.",
        '',
        '| Сценарій | Комітів | Застосунок p50 / p95 / p99, мс | Застосунок max, мс | wal_write | wal_write, середнє мс | wal_sync | wal_sync, середнє мс | wal_sync сумарно, мс |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- |'
    );
    for (const result of results) {
        const metrics = result.metrics;
        const wal = result.statements.wal;
        lines.push(
            `| ${result.scenario} | ${metrics.commits} | ${fixed(metrics.commitP50Ms)} / ${fixed(metrics.commitP95Ms)} / ${fixed(metrics.commitP99Ms)} | ${fixed(metrics.commitMaxMs)} | ${wal.wal_write} | ${fixed(wal.writeMeanMs, 3)} | ${wal.wal_sync} | ${fixed(wal.syncMeanMs, 3)} | ${fixed(wal.wal_sync_time, 0)} |`
        );
    }
    lines.push(
        '',
        '## pg_stat_statements',
        '',
        'Скидається на початку виміру, читається після завершення k6. Час - виконання запиту в Postgres, без мережі й очікування пулу; для COMMIT сам коміт (скидання WAL) сюди не входить. Топ-10 за сумарним часом.',
        ''
    );
    for (const result of results) {
        lines.push(
            `### ${result.scenario}`,
            '',
            '| Запит | Викликів | Сумарно, мс | Середнє, мс | stddev, мс | max, мс | Рядків |',
            '| --- | --- | --- | --- | --- | --- | --- |'
        );
        for (const row of result.statements.rows.slice(0, 10)) {
            const query = row.query.length > 120 ? `${row.query.slice(0, 117)}...` : row.query;
            lines.push(
                `| \`${query.replace(/\|/g, '\\|')}\` | ${row.calls} | ${fixed(row.total_exec_time, 0)} | ${fixed(row.mean_exec_time, 3)} | ${fixed(row.stddev_exec_time, 3)} | ${fixed(row.max_exec_time, 2)} | ${row.rows} |`
            );
        }
        lines.push('');
    }
    lines.push(
        '## Файли',
        '',
        '- `<сценарій>.cpuprofile` - відкривається в Chrome DevTools (Performance → Load profile) або speedscope;',
        "- `<сценарій>.metrics.json` - сирі секундні метрики і всі взяття з'єднань;",
        '- `explain-createGrade.txt` - EXPLAIN (ANALYZE, BUFFERS) усіх запитів POST /grades;',
        '- `explain-reads.txt` - EXPLAIN (ANALYZE, BUFFERS) головних запитів читань.'
    );
    writeFileSync(path.join(dir, 'profile.md'), `${lines.join('\n')}\n`);
    writeFileSync(
        path.join(dir, 'profile.json'),
        JSON.stringify({ ...info, config, results }, null, 4)
    );
}

async function runProfile() {
    if (!Number.isInteger(config.rate) || config.rate <= 0) {
        throw new Error('load/load.config.json: rate is not set, run make load-calibrate first');
    }
    let fixture = loadData(profileDbFiles);
    const needed = Math.ceil(config.rate * (config.warmupSeconds + config.durationSeconds)) + 2;
    if (config.scenarios.includes('createGrade') && needed > fixture.freePairs.length) {
        throw new Error(
            `createGrade needs ${needed} free pairs at ${config.rate} requests/s, fixture has ${fixture.freePairs.length}`
        );
    }
    const stamp = `${timestamp()}-profile`;
    const dir = prepare(stamp);
    mkdirSync(PROFILES_DIR, { recursive: true });
    chmodSync(PROFILES_DIR, 0o777);
    const startedAt = new Date().toISOString();
    const results = [];
    let fresh = true;
    for (const scenario of config.scenarios) {
        if (!fresh) fixture = loadData(profileDbFiles);
        fresh = false;
        const name = `${stamp}-${scenario}`;
        startProfiledApp(name);
        let result;
        try {
            result = await runK6({
                scenario,
                rate: config.rate,
                warmupSeconds: config.warmupSeconds,
                durationSeconds: config.durationSeconds,
                out: `${stamp}/${scenario}.json`,
                statements: true,
            });
        } finally {
            stopProfiledApp(name);
        }
        const cpuFile = path.join(dir, `${scenario}.cpuprofile`);
        const metricsFile = path.join(dir, `${scenario}.metrics.json`);
        renameSync(path.join(PROFILES_DIR, `${name}.cpuprofile`), cpuFile);
        renameSync(path.join(PROFILES_DIR, `${name}.metrics.json`), metricsFile);
        const metrics = JSON.parse(readFileSync(metricsFile, 'utf8'));
        results.push({
            ...result,
            profile: analyzeCpuProfile(cpuFile, metrics.clock, result.window),
            metrics: analyzeMetrics(metrics, result.window),
        });
    }
    loadData(profileDbFiles);
    runExplain(dir);
    const info = { ...information(fixture, results[0]), startedAt };
    writeProfileReport(dir, info, results);
    process.stdout.write(`Report: ${path.join(dir, 'profile.md')}\n`);
    return true;
}

const modes = { run: runLoad, calibrate: runCalibration, profile: runProfile };

try {
    if (!modes[mode]) throw new Error(`unknown mode: ${mode}`);
    const ok = mode === 'calibrate' ? await runCalibration() : await modes[mode]();
    process.exit(ok ? 0 : 1);
} catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
}
