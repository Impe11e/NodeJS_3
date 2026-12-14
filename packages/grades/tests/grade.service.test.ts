import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createGradeService, type GradeService } from '../src/index.js';
import type { Subject, User } from '../src/types.js';
import { createFakes, TestError, type Fakes } from './fakes.js';
import {
    averages,
    gradeViews,
    groupStudents,
    GROUP_ID,
    invalidScores,
    lesson,
    LESSON_ID,
    MISSING_ID,
    NOW,
    otherGroupStudent,
    otherTeacher,
    student,
    subject,
    SUBJECT_ID,
    teacher,
    UUID_RE,
    validScores,
} from './fixtures.js';

let fakes: Fakes;
let gradeService: GradeService;

function setup(
    users: User[] = [teacher, otherTeacher, student, otherGroupStudent],
    subjects: Subject[] = [subject]
): void {
    fakes = createFakes({
        lessons: [lesson],
        subjects,
        teaching: [[teacher.id, SUBJECT_ID]],
        users,
    });
    gradeService = createGradeService(fakes.dependencies);
}

async function catchError(promise: Promise<unknown>): Promise<unknown> {
    return promise.then(
        () => {
            throw new Error('Expected promise to reject');
        },
        (error: unknown) => error
    );
}

async function expectError(
    promise: Promise<unknown>,
    statusCode: number,
    message: string
): Promise<void> {
    const error = await catchError(promise);
    expect(error).toBeInstanceOf(TestError);
    expect(error).toMatchObject({ statusCode, message });
}

function expectNothingCalled(): void {
    expect(fakes.creation.loadCalls).toEqual([]);
    expect(fakes.creation.insertCalls).toEqual([]);
    expect(fakes.lessons.getByIdCalls).toEqual([]);
    expect(fakes.subjects.getByIdCalls).toEqual([]);
    expect(fakes.subjects.requireTeacherCalls).toEqual([]);
    expect(fakes.users.groupCalls).toEqual([]);
    expect(fakes.grades.findViewsCalls).toEqual([]);
    expect(fakes.grades.averageCalls).toEqual([]);
    expect(fakes.logger.entries).toEqual([]);
}

beforeEach(() => {
    setup();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('gradeService.create', () => {
    describe('успішне створення', () => {
        test.each(validScores)('оцінка %i зберігається й повертається', async (score) => {
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(new Date(NOW));

            const result = await gradeService.create(teacher, student.id, LESSON_ID, score);

            expect(fakes.creation.loadCalls).toEqual([[teacher.id, student.id, LESSON_ID]]);
            expect(fakes.creation.insertCalls).toEqual([
                {
                    id: expect.stringMatching(UUID_RE),
                    studentId: student.id,
                    lessonId: LESSON_ID,
                    score,
                    createdAt: NOW,
                },
            ]);
            expect(result).toEqual({
                id: fakes.creation.insertCalls[0].id,
                studentId: student.id,
                lessonId: LESSON_ID,
                score,
                createdAt: NOW,
            });
            expect(fakes.logger.entries).toEqual([
                {
                    level: 'info',
                    context: {
                        gradeId: result.id,
                        teacherId: teacher.id,
                        studentId: student.id,
                        lessonId: LESSON_ID,
                        score,
                    },
                    message: 'Grade created',
                },
            ]);
        });

        test('інші порти не викликаються — лише завантаження контексту й вставка', async () => {
            await gradeService.create(teacher, student.id, LESSON_ID, 90);

            expect(fakes.lessons.getByIdCalls).toEqual([]);
            expect(fakes.subjects.getByIdCalls).toEqual([]);
            expect(fakes.subjects.requireTeacherCalls).toEqual([]);
            expect(fakes.users.groupCalls).toEqual([]);
            expect(fakes.grades.findViewsCalls).toEqual([]);
            expect(fakes.grades.averageCalls).toEqual([]);
        });

        test('повертає саме те, що повернуло сховище', async () => {
            const result = await gradeService.create(teacher, student.id, LESSON_ID, 77);

            expect(result).toBe(fakes.creation.lastInserted);
            expect(result).not.toBe(fakes.creation.insertCalls[0]);
        });

        test('id кожної оцінки — UUID і різний для різних оцінок', async () => {
            setup([teacher, student, ...groupStudents]);

            const first = await gradeService.create(teacher, student.id, LESSON_ID, 90);
            const second = await gradeService.create(teacher, groupStudents[0].id, LESSON_ID, 91);

            expect(first.id).toMatch(UUID_RE);
            expect(second.id).toMatch(UUID_RE);
            expect(first.id).not.toBe(second.id);
        });
    });

    describe('роль', () => {
        test('студент не ставить оцінки — 403, нічого не викликається', async () => {
            await expectError(
                gradeService.create(student, student.id, LESSON_ID, 90),
                403,
                'Only teachers can assign grades'
            );

            expectNothingCalled();
        });
    });

    describe('валідація оцінки', () => {
        test.each(invalidScores)('%s — 400, нічого не викликається', async (_label, score) => {
            await expectError(
                gradeService.create(teacher, student.id, LESSON_ID, score),
                400,
                'Score must be an integer between 1 and 100'
            );

            expectNothingCalled();
        });
    });

    describe('помилки залежностей', () => {
        test('заняття не знайдено — 404, вставки немає', async () => {
            await expectError(
                gradeService.create(teacher, student.id, MISSING_ID, 90),
                404,
                'Lesson not found'
            );

            expect(fakes.creation.loadCalls).toEqual([[teacher.id, student.id, MISSING_ID]]);
            expect(fakes.creation.insertCalls).toEqual([]);
            expect(fakes.logger.entries).toEqual([]);
        });

        test('заняття не знайдено має пріоритет над відсутнім студентом', async () => {
            await expectError(
                gradeService.create(otherTeacher, MISSING_ID, MISSING_ID, 90),
                404,
                'Lesson not found'
            );
        });

        test('предмет заняття не знайдено — 404, вставки немає', async () => {
            setup(undefined, []);

            await expectError(
                gradeService.create(teacher, student.id, LESSON_ID, 90),
                404,
                'Subject not found'
            );

            expect(fakes.creation.insertCalls).toEqual([]);
            expect(fakes.logger.entries).toEqual([]);
        });

        test('вчитель не веде предмет — 403, вставки немає', async () => {
            await expectError(
                gradeService.create(otherTeacher, student.id, LESSON_ID, 90),
                403,
                'Teacher does not lead this subject'
            );

            expect(fakes.creation.loadCalls).toEqual([[otherTeacher.id, student.id, LESSON_ID]]);
            expect(fakes.creation.insertCalls).toEqual([]);
            expect(fakes.logger.entries).toEqual([
                {
                    level: 'warn',
                    context: { teacherId: otherTeacher.id, subjectId: SUBJECT_ID },
                    message: 'Teacher does not lead this subject',
                },
            ]);
        });

        test('вчитель не веде предмет має пріоритет над відсутнім студентом', async () => {
            await expectError(
                gradeService.create(otherTeacher, MISSING_ID, LESSON_ID, 90),
                403,
                'Teacher does not lead this subject'
            );
        });

        test('студента не знайдено — 404, вставки немає', async () => {
            await expectError(
                gradeService.create(teacher, MISSING_ID, LESSON_ID, 90),
                404,
                'Student not found'
            );

            expect(fakes.creation.loadCalls).toEqual([[teacher.id, MISSING_ID, LESSON_ID]]);
            expect(fakes.creation.insertCalls).toEqual([]);
            expect(fakes.logger.entries).toEqual([]);
        });

        test('student_id належить не студенту — 404, вставки немає', async () => {
            await expectError(
                gradeService.create(teacher, otherTeacher.id, LESSON_ID, 90),
                404,
                'Student not found'
            );

            expect(fakes.creation.insertCalls).toEqual([]);
            expect(fakes.logger.entries).toEqual([]);
        });

        test('помилка завантаження контексту прокидається без змін, вставки немає', async () => {
            const failure = new TestError(503, 'Data source is unavailable');
            fakes.creation.loadFailure = failure;

            const error = await catchError(gradeService.create(teacher, student.id, LESSON_ID, 90));

            expect(error).toBe(failure);
            expect(fakes.creation.insertCalls).toEqual([]);
            expect(fakes.logger.entries).toEqual([]);
        });
    });

    describe('правила оцінювання', () => {
        test('студент не з групи заняття — 403, вставки немає', async () => {
            await expectError(
                gradeService.create(teacher, otherGroupStudent.id, LESSON_ID, 90),
                403,
                'Student is not in the lesson group'
            );

            expect(fakes.creation.insertCalls).toEqual([]);
            expect(fakes.logger.entries).toEqual([
                {
                    level: 'warn',
                    context: { studentId: otherGroupStudent.id, lessonId: LESSON_ID },
                    message: 'Student is not in the lesson group',
                },
            ]);
        });

        test('повторна оцінка — 409, дубль не зберігається', async () => {
            await gradeService.create(teacher, student.id, LESSON_ID, 90);

            await expectError(
                gradeService.create(teacher, student.id, LESSON_ID, 91),
                409,
                'Grade for this student and lesson already exists'
            );

            expect(fakes.creation.insertCalls).toHaveLength(2);
            expect(fakes.creation.grades).toHaveLength(1);
            expect(fakes.creation.grades[0].score).toBe(90);
            expect(fakes.logger.entries[1]).toEqual({
                level: 'warn',
                context: { studentId: student.id, lessonId: LESSON_ID },
                message: 'Grade already exists',
            });
        });
    });

    describe('помилка сховища', () => {
        test('помилка сховища прокидається без змін', async () => {
            const failure = new Error('connection lost');
            fakes.creation.insertFailure = failure;

            const error = await catchError(gradeService.create(teacher, student.id, LESSON_ID, 90));

            expect(error).toBe(failure);
            expect(fakes.logger.entries).toEqual([]);
        });

        test('помилка 503 зі сховища прокидається без змін', async () => {
            const failure = new TestError(503, 'Data source is unavailable');
            fakes.creation.insertFailure = failure;

            const error = await catchError(gradeService.create(teacher, student.id, LESSON_ID, 90));

            expect(error).toBe(failure);
        });

        test('помилка БД з кодом прокидається без змін', async () => {
            const failure = Object.assign(new Error('duplicate key'), { code: '23505' });
            fakes.creation.insertFailure = failure;

            const error = await catchError(gradeService.create(teacher, student.id, LESSON_ID, 90));

            expect(error).toBe(failure);
        });
    });
});

describe('gradeService.openLesson', () => {
    test('повертає заняття зі списком студентів групи в тому ж порядку', async () => {
        setup([teacher, ...groupStudents]);

        const result = await gradeService.openLesson(teacher, LESSON_ID);

        expect(fakes.lessons.getByIdCalls).toEqual([LESSON_ID]);
        expect(fakes.subjects.requireTeacherCalls).toEqual([[teacher.id, SUBJECT_ID]]);
        expect(fakes.users.groupCalls).toEqual([GROUP_ID]);
        expect(result).toEqual({
            lesson_id: LESSON_ID,
            date: lesson.date,
            subject_name: subject.name,
            students: [
                { student_id: groupStudents[0].id, student_name: groupStudents[0].name },
                { student_id: groupStudents[1].id, student_name: groupStudents[1].name },
            ],
        });
        expect(fakes.logger.entries).toEqual([
            {
                level: 'info',
                context: { lessonId: LESSON_ID, teacherId: teacher.id, studentCount: 2 },
                message: 'Lesson opened',
            },
        ]);
    });

    test('група без студентів — порожній список', async () => {
        setup([teacher]);

        const result = await gradeService.openLesson(teacher, LESSON_ID);

        expect(result).toEqual({
            lesson_id: LESSON_ID,
            date: lesson.date,
            subject_name: subject.name,
            students: [],
        });
    });

    test('не вчитель — 403, нічого не викликається', async () => {
        await expectError(
            gradeService.openLesson(student, LESSON_ID),
            403,
            'Only teachers can open lessons'
        );

        expectNothingCalled();
    });

    test('заняття не знайдено — 404, далі нічого не викликається', async () => {
        await expectError(gradeService.openLesson(teacher, MISSING_ID), 404, 'Lesson not found');

        expect(fakes.subjects.requireTeacherCalls).toEqual([]);
        expect(fakes.users.groupCalls).toEqual([]);
    });

    test('вчитель не веде предмет — 403, студентів не запитує', async () => {
        await expectError(
            gradeService.openLesson(otherTeacher, LESSON_ID),
            403,
            'Teacher does not lead this subject'
        );

        expect(fakes.users.groupCalls).toEqual([]);
    });

    test('помилка джерела даних прокидається без змін', async () => {
        const failure = new TestError(503, 'Data source is unavailable');
        fakes.users.failure = failure;

        const error = await catchError(gradeService.openLesson(teacher, LESSON_ID));

        expect(error).toBe(failure);
    });
});

describe('gradeService.listForStudent', () => {
    beforeEach(() => {
        fakes.grades.views.set(student.id, gradeViews);
    });

    test('без фільтрів — оцінки поточного студента, фільтри не перевіряються', async () => {
        const result = await gradeService.listForStudent(student);

        expect(fakes.subjects.getByIdCalls).toEqual([]);
        expect(fakes.lessons.getByIdCalls).toEqual([]);
        expect(fakes.grades.findViewsCalls).toStrictEqual([
            [student.id, { subjectId: undefined, lessonId: undefined }],
        ]);
        expect(result).toBe(gradeViews);
    });

    test('фільтр за предметом — предмет перевіряється й передається', async () => {
        const result = await gradeService.listForStudent(student, SUBJECT_ID);

        expect(fakes.subjects.getByIdCalls).toEqual([SUBJECT_ID]);
        expect(fakes.lessons.getByIdCalls).toEqual([]);
        expect(fakes.grades.findViewsCalls).toStrictEqual([
            [student.id, { subjectId: SUBJECT_ID, lessonId: undefined }],
        ]);
        expect(result).toBe(gradeViews);
    });

    test('фільтр за заняттям — заняття перевіряється й передається', async () => {
        const result = await gradeService.listForStudent(student, undefined, LESSON_ID);

        expect(fakes.subjects.getByIdCalls).toEqual([]);
        expect(fakes.lessons.getByIdCalls).toEqual([LESSON_ID]);
        expect(fakes.grades.findViewsCalls).toStrictEqual([
            [student.id, { subjectId: undefined, lessonId: LESSON_ID }],
        ]);
        expect(result).toBe(gradeViews);
    });

    test('обидва фільтри — перевіряються обидва й передаються разом', async () => {
        const result = await gradeService.listForStudent(student, SUBJECT_ID, LESSON_ID);

        expect(fakes.subjects.getByIdCalls).toEqual([SUBJECT_ID]);
        expect(fakes.lessons.getByIdCalls).toEqual([LESSON_ID]);
        expect(fakes.grades.findViewsCalls).toStrictEqual([
            [student.id, { subjectId: SUBJECT_ID, lessonId: LESSON_ID }],
        ]);
        expect(result).toBe(gradeViews);
    });

    test('студент без оцінок — порожній список', async () => {
        fakes.grades.views.clear();

        const result = await gradeService.listForStudent(student);

        expect(result).toEqual([]);
    });

    test('не студент — 403, нічого не викликається', async () => {
        await expectError(
            gradeService.listForStudent(teacher, SUBJECT_ID, LESSON_ID),
            403,
            'Only students can view grades'
        );

        expectNothingCalled();
    });

    test('предмет не знайдено — 404, оцінки не вибираються', async () => {
        await expectError(
            gradeService.listForStudent(student, MISSING_ID, LESSON_ID),
            404,
            'Subject not found'
        );

        expect(fakes.lessons.getByIdCalls).toEqual([]);
        expect(fakes.grades.findViewsCalls).toEqual([]);
    });

    test('заняття не знайдено — 404, оцінки не вибираються', async () => {
        await expectError(
            gradeService.listForStudent(student, undefined, MISSING_ID),
            404,
            'Lesson not found'
        );

        expect(fakes.grades.findViewsCalls).toEqual([]);
    });

    test('помилка джерела даних прокидається без змін', async () => {
        const failure = new TestError(503, 'Data source is unavailable');
        fakes.grades.failure = failure;

        const error = await catchError(gradeService.listForStudent(student));

        expect(error).toBe(failure);
    });
});

describe('gradeService.averageForStudent', () => {
    test.each(averages)('повертає середній бал %s', async (average) => {
        fakes.grades.averages.set(student.id, average);

        const result = await gradeService.averageForStudent(student);

        expect(fakes.grades.averageCalls).toEqual([student.id]);
        expect(result).toBe(average);
    });

    test('студент без оцінок — null', async () => {
        const result = await gradeService.averageForStudent(student);

        expect(fakes.grades.averageCalls).toEqual([student.id]);
        expect(result).toBeNull();
    });

    test('не студент — 403, середній не обчислюється', async () => {
        await expectError(
            gradeService.averageForStudent(teacher),
            403,
            'Only students can view average'
        );

        expectNothingCalled();
    });

    test('помилка джерела даних прокидається без змін', async () => {
        const failure = new TestError(503, 'Data source is unavailable');
        fakes.grades.failure = failure;

        const error = await catchError(gradeService.averageForStudent(student));

        expect(error).toBe(failure);
    });
});
