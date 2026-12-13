import type {
    GradeErrors,
    GradeLogger,
    GradeServiceDependencies,
    GradeStore,
    LessonLookup,
    SubjectLookup,
    UserLookup,
} from '../src/ports.js';
import type { Grade, GradeFilters, GradeView, Lesson, Subject, User } from '../src/types.js';

export class TestError extends Error {
    constructor(
        readonly statusCode: number,
        message: string
    ) {
        super(message);
        this.name = 'TestError';
    }
}

export const testErrors: GradeErrors = {
    badRequest: (message) => new TestError(400, message),
    forbidden: (message) => new TestError(403, message),
    conflict: (message) => new TestError(409, message),
};

export class FakeLessons implements LessonLookup {
    readonly getByIdCalls: string[] = [];
    failure: Error | undefined;

    constructor(private readonly lessons: Lesson[]) {}

    async getById(id: string): Promise<Lesson> {
        this.getByIdCalls.push(id);
        if (this.failure) throw this.failure;
        const lesson = this.lessons.find((item) => item.id === id);
        if (!lesson) throw new TestError(404, 'Lesson not found');
        return lesson;
    }
}

export class FakeSubjects implements SubjectLookup {
    readonly getByIdCalls: string[] = [];
    readonly requireTeacherCalls: Array<[string, string]> = [];

    constructor(
        private readonly subjects: Subject[],
        private readonly teaching: Array<[string, string]>
    ) {}

    async getById(id: string): Promise<Subject> {
        this.getByIdCalls.push(id);
        const subject = this.subjects.find((item) => item.id === id);
        if (!subject) throw new TestError(404, 'Subject not found');
        return subject;
    }

    async requireTeacherOfSubject(teacherId: string, subjectId: string): Promise<Subject> {
        this.requireTeacherCalls.push([teacherId, subjectId]);
        const subject = this.subjects.find((item) => item.id === subjectId);
        if (!subject) throw new TestError(404, 'Subject not found');
        const leads = this.teaching.some(
            ([teacher, taught]) => teacher === teacherId && taught === subjectId
        );
        if (!leads) throw new TestError(403, 'Teacher does not lead this subject');
        return subject;
    }
}

export class FakeUsers implements UserLookup {
    readonly requireStudentCalls: string[] = [];
    readonly groupCalls: string[] = [];
    failure: Error | undefined;

    constructor(private readonly users: User[]) {}

    async requireStudent(id: string): Promise<User> {
        this.requireStudentCalls.push(id);
        const user = this.users.find((item) => item.id === id);
        if (!user || user.role !== 'STUDENT') throw new TestError(404, 'Student not found');
        return user;
    }

    async getStudentsByGroupId(groupId: string): Promise<User[]> {
        this.groupCalls.push(groupId);
        if (this.failure) throw this.failure;
        return this.users.filter((user) => user.role === 'STUDENT' && user.groupId === groupId);
    }
}

export class FakeGradeStore implements GradeStore {
    readonly grades: Grade[] = [];
    readonly insertCalls: Grade[] = [];
    readonly findViewsCalls: Array<[string, GradeFilters | undefined]> = [];
    readonly averageCalls: string[] = [];
    readonly views = new Map<string, GradeView[]>();
    readonly averages = new Map<string, number | null>();
    lastInserted: Grade | undefined;
    failure: Error | undefined;

    async insert(grade: Grade): Promise<Grade | undefined> {
        this.insertCalls.push(grade);
        if (this.failure) throw this.failure;
        const exists = this.grades.some(
            (item) => item.studentId === grade.studentId && item.lessonId === grade.lessonId
        );
        if (exists) return undefined;
        this.lastInserted = { ...grade };
        this.grades.push(this.lastInserted);
        return this.lastInserted;
    }

    async findViewsByStudentId(studentId: string, filters?: GradeFilters): Promise<GradeView[]> {
        this.findViewsCalls.push([studentId, filters]);
        if (this.failure) throw this.failure;
        return this.views.get(studentId) ?? [];
    }

    async averageByStudentId(studentId: string): Promise<number | null> {
        this.averageCalls.push(studentId);
        if (this.failure) throw this.failure;
        return this.averages.get(studentId) ?? null;
    }
}

export interface LogEntry {
    level: 'info' | 'warn';
    context: object;
    message: string;
}

export class FakeLogger implements GradeLogger {
    readonly entries: LogEntry[] = [];

    info(context: object, message: string): void {
        this.entries.push({ level: 'info', context, message });
    }

    warn(context: object, message: string): void {
        this.entries.push({ level: 'warn', context, message });
    }
}

export interface Fakes {
    grades: FakeGradeStore;
    lessons: FakeLessons;
    subjects: FakeSubjects;
    users: FakeUsers;
    logger: FakeLogger;
    dependencies: GradeServiceDependencies;
}

export function createFakes(data: {
    lessons: Lesson[];
    subjects: Subject[];
    teaching: Array<[string, string]>;
    users: User[];
}): Fakes {
    const grades = new FakeGradeStore();
    const lessons = new FakeLessons(data.lessons);
    const subjects = new FakeSubjects(data.subjects, data.teaching);
    const users = new FakeUsers(data.users);
    const logger = new FakeLogger();
    return {
        grades,
        lessons,
        subjects,
        users,
        logger,
        dependencies: { grades, lessons, subjects, users, logger, errors: testErrors },
    };
}
