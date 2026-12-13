import { execFile, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const mode = process.argv[2] ?? 'run';
const config = JSON.parse(readFileSync('load/load.config.json', 'utf8'));
const compose = ['compose', '-p', 'node3-load', '-f', 'docker-compose.load.yml'];
const K6_CONTAINER = 'node3-load-k6';
const ELAPSED_RE = /running \((?:(\d+)m)?(\d+(?:\.\d+)?)s\)/;
const SUMMARY_RE = / rate=\d+\/s /;
const execFileAsync = promisify(execFile);
const userArgs =
    typeof process.getuid === 'function'
        ? ['--user', `${process.getuid()}:${process.getgid()}`]
        : [];

function run(command, args) {
    return spawnSync(command, args, { stdio: 'inherit' }).status ?? 1;
}

function capture(command, args) {
    const result = spawnSync(command, args, { encoding: 'utf8' });
    return result.status === 0 ? result.stdout.trim() : null;
}

function loadData() {
    if (run('make', ['load-data']) !== 0) {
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

async function runK6({ scenario, rate, warmupSeconds, durationSeconds, out }) {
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
    let finished = false;
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
        buffer += chunk;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
            const match = ELAPSED_RE.exec(line);
            if (match) elapsed = Number(match[1] ?? 0) * 60 + Number(match[2]);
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
    return { ...result, k6ExitCode: status, resources: summarizeResources(samples) };
}

function timestamp() {
    return new Date().toISOString().replace(/\..+$/, '').replace(/:/g, '-');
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

async function runLoad() {
    if (!Number.isInteger(config.rate) || config.rate <= 0) {
        throw new Error('load/load.config.json: rate is not set, run make load-calibrate first');
    }
    const stamp = timestamp();
    const dir = prepare(stamp);
    const startedAt = new Date().toISOString();
    const results = [];
    let fixture = null;
    for (let round = 1; round <= config.rounds; round += 1) {
        for (const scenario of config.scenarios) {
            fixture = loadData();
            const needed =
                Math.ceil(config.rate * (config.warmupSeconds + config.durationSeconds)) + 2;
            if (scenario === 'createGrade' && needed > fixture.freePairs.length) {
                throw new Error(
                    `createGrade needs ${needed} free pairs, fixture has ${fixture.freePairs.length}`
                );
            }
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
    const stamp = `${timestamp()}-calibration`;
    const dir = prepare(stamp);
    const startedAt = new Date().toISOString();
    const results = [];
    let fixture = null;
    for (const rate of rates) {
        fixture = loadData();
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

try {
    const ok = mode === 'calibrate' ? await runCalibration() : await runLoad();
    process.exit(ok ? 0 : 1);
} catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
}
