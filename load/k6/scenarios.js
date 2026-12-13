import http from 'k6/http';
import exec from 'k6/execution';
import { SharedArray } from 'k6/data';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://app:3000';
const FIXTURE = __ENV.FIXTURE || '/reports/fixture.json';
const SCENARIO = __ENV.SCENARIO || 'mixed';
const RATE = Number(__ENV.RATE);
const WARMUP = Number(__ENV.WARMUP);
const DURATION = Number(__ENV.DURATION);
const SEED = Number(__ENV.SEED || 1);
const VU_RESERVE = Number(__ENV.VU_RESERVE || 0.2);
const OUT = __ENV.OUT;

const MIXED_WEIGHTS = [
    ['gradesBySubject', 50],
    ['lessonRoster', 20],
    ['average', 15],
    ['createGrade', 10],
    ['gradesByLesson', 5],
];

function readFixture() {
    return JSON.parse(open(FIXTURE));
}

const students = new SharedArray('students', () => readFixture().students);
const teachers = new SharedArray('teachers', () => readFixture().teachers);
const lessons = new SharedArray('lessons', () => readFixture().lessons);
const freePairs = new SharedArray('freePairs', () => readFixture().freePairs);
const freeKeys = new SharedArray('freeKeys', () =>
    readFixture()
        .freePairs.map((pair) => `${pair.studentId}|${pair.lessonId}`)
        .sort()
);

const subjectIds = [...new Set(teachers.map((teacher) => teacher.subjectId))].sort();
const teachersBySubject = groupIndexes(teachers, (teacher) => teacher.subjectId);
const lessonsByGroup = groupIndexes(lessons, (lesson) => lesson.groupId);
const warmupIterations = Math.ceil(RATE * WARMUP) + 1;
const phaseIterations = Math.ceil(RATE * Math.max(WARMUP, DURATION)) + 2;
const postSlots = new SharedArray('postSlots', () => {
    if (SCENARIO !== 'mixed') return [];
    const slots = [];
    let count = 0;
    for (let index = 0; index < phaseIterations; index += 1) {
        if (mixedRequest(index) === 'createGrade') {
            slots.push(count);
            count += 1;
        } else {
            slots.push(-1);
        }
    }
    return slots;
});
const warmupSlots = SCENARIO === 'mixed' ? countPosts(warmupIterations) : warmupIterations;

const measuredDuration = new Trend('measured_duration', true);
const measuredRequests = new Counter('measured_requests');

function groupIndexes(items, keyOf) {
    const groups = {};
    for (let index = 0; index < items.length; index += 1) {
        const key = keyOf(items[index]);
        (groups[key] = groups[key] || []).push(index);
    }
    return groups;
}

function arrivalRate(startTime, duration) {
    return {
        executor: 'constant-arrival-rate',
        rate: RATE,
        timeUnit: '1s',
        duration: `${duration}s`,
        startTime: `${startTime}s`,
        preAllocatedVUs: Math.max(50, Math.ceil(RATE * VU_RESERVE)),
        maxVUs: Math.max(100, RATE),
    };
}

export const options = {
    summaryTrendStats: ['p(50)', 'p(95)', 'p(99)', 'avg', 'min', 'max', 'count'],
    thresholds: {
        http_req_failed: ['rate==0'],
        'dropped_iterations{scenario:warmup}': ['count==0'],
        'dropped_iterations{scenario:measure}': ['count==0'],
    },
    scenarios: {
        warmup: arrivalRate(0, WARMUP),
        measure: arrivalRate(WARMUP, DURATION),
    },
};

function random(index, salt) {
    let x = (SEED ^ Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
    x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function pick(items, index, salt) {
    return items[Math.floor(random(index, salt) * items.length)];
}

function isFree(studentId, lessonId) {
    const key = `${studentId}|${lessonId}`;
    let low = 0;
    let high = freeKeys.length - 1;
    while (low <= high) {
        const middle = (low + high) >> 1;
        const current = freeKeys[middle];
        if (current === key) return true;
        if (current < key) low = middle + 1;
        else high = middle - 1;
    }
    return false;
}

function headers(userId) {
    return { headers: { 'X-User-Id': userId, 'Content-Type': 'application/json' } };
}

const requests = {
    gradesBySubject(index) {
        const student = pick(students, index, 1);
        const subjectId = pick(subjectIds, index, 2);
        return http.get(`${BASE_URL}/grades?subject_id=${subjectId}`, {
            ...headers(student.id),
            tags: { endpoint: 'gradesBySubject' },
        });
    },
    lessonRoster(index) {
        const lesson = lessons[Math.floor(random(index, 3) * lessons.length)];
        const teacher = teachers[pick(teachersBySubject[lesson.subjectId], index, 4)];
        return http.get(`${BASE_URL}/lessons/${lesson.id}`, {
            ...headers(teacher.id),
            tags: { endpoint: 'lessonRoster' },
        });
    },
    average(index) {
        const student = pick(students, index, 5);
        return http.get(`${BASE_URL}/grades/average`, {
            ...headers(student.id),
            tags: { endpoint: 'average' },
        });
    },
    createGrade(index, phase) {
        const slot = SCENARIO === 'mixed' ? postSlots[index] : index;
        const position = phase === 'warmup' ? freePairs.length - 1 - slot : slot;
        if (phase !== 'warmup' && position >= freePairs.length - warmupSlots) {
            exec.test.abort('free pairs for POST /grades are exhausted');
        }
        const pair = freePairs[position];
        const score = 1 + Math.floor(random(index, 6) * 100);
        return http.post(
            `${BASE_URL}/grades`,
            JSON.stringify({ student_id: pair.studentId, lesson_id: pair.lessonId, score }),
            { ...headers(pair.teacherId), tags: { endpoint: 'createGrade' } }
        );
    },
    gradesByLesson(index) {
        const student = pick(students, index, 7);
        const groupLessons = lessonsByGroup[student.groupId];
        let offset = Math.floor(random(index, 8) * groupLessons.length);
        let lesson = lessons[groupLessons[offset]];
        while (isFree(student.id, lesson.id)) {
            offset = (offset + 1) % groupLessons.length;
            lesson = lessons[groupLessons[offset]];
        }
        return http.get(`${BASE_URL}/grades?lesson_id=${lesson.id}`, {
            ...headers(student.id),
            tags: { endpoint: 'gradesByLesson' },
        });
    },
};

function countPosts(iterations) {
    let count = 0;
    for (let index = 0; index < iterations; index += 1) {
        if (mixedRequest(index) === 'createGrade') count += 1;
    }
    return count;
}

function mixedRequest(index) {
    const roll = random(index, 9) * 100;
    let bound = 0;
    for (const [name, weight] of MIXED_WEIGHTS) {
        bound += weight;
        if (roll < bound) return name;
    }
    return MIXED_WEIGHTS[MIXED_WEIGHTS.length - 1][0];
}

export function setup() {
    if (!requests[SCENARIO] && SCENARIO !== 'mixed') {
        exec.test.abort(`unknown scenario: ${SCENARIO}`);
    }
    const health = http.get(`${BASE_URL}/health`);
    if (health.status !== 200) exec.test.abort(`/health returned ${health.status}`);
    return { sha: http.get(`${BASE_URL}/version`).json('sha') };
}

export default function () {
    const phase = exec.scenario.name;
    const index = exec.scenario.iterationInTest;
    const name = SCENARIO === 'mixed' ? mixedRequest(index) : SCENARIO;
    const response = requests[name](index, phase);
    if (phase === 'measure') {
        measuredDuration.add(response.timings.duration);
        measuredRequests.add(1);
    }
}

function droppedCount(metrics, phase) {
    const metric = metrics[`dropped_iterations{scenario:${phase}}`];
    return metric ? metric.values.count : 0;
}

function thresholdsPassed(metrics) {
    return Object.values(metrics).every((metric) =>
        Object.values(metric.thresholds || {}).every((threshold) => threshold.ok)
    );
}

export function handleSummary(data) {
    const duration = data.metrics.measured_duration ? data.metrics.measured_duration.values : {};
    const count = data.metrics.measured_requests ? data.metrics.measured_requests.values.count : 0;
    const failed = data.metrics.http_req_failed.values;
    const result = {
        scenario: SCENARIO,
        rate: RATE,
        warmupSeconds: WARMUP,
        durationSeconds: DURATION,
        seed: SEED,
        sha: data.setup_data ? data.setup_data.sha : null,
        p50: duration['p(50)'] ?? null,
        p95: duration['p(95)'] ?? null,
        p99: duration['p(99)'] ?? null,
        requests: count,
        requestsPerSecond: count / DURATION,
        failedRequests: failed.passes,
        failedRate: failed.rate,
        vuReserve: VU_RESERVE,
        droppedWarmup: droppedCount(data.metrics, 'warmup'),
        droppedMeasure: droppedCount(data.metrics, 'measure'),
        maxVUs: data.metrics.vus_max ? data.metrics.vus_max.values.max : null,
        thresholdsPassed: thresholdsPassed(data.metrics),
    };
    const line = `${SCENARIO} rate=${RATE}/s p50=${result.p50}ms p95=${result.p95}ms p99=${result.p99}ms rps=${result.requestsPerSecond} failed=${result.failedRequests} dropped warmup=${result.droppedWarmup} measure=${result.droppedMeasure}\n`;
    return OUT ? { [OUT]: JSON.stringify(result, null, 4), stdout: line } : { stdout: line };
}
