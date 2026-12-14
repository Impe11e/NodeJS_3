import { randomUUID } from 'node:crypto';
import type { GradeServiceDependencies } from './ports.js';
import type { Grade, GradeView, LessonRoster, User } from './types.js';

export interface GradeService {
    create(teacher: User, studentId: string, lessonId: string, score: number): Promise<Grade>;
    openLesson(teacher: User, lessonId: string): Promise<LessonRoster>;
    listForStudent(student: User, subjectId?: string, lessonId?: string): Promise<GradeView[]>;
    averageForStudent(student: User): Promise<number | null>;
}

export function createGradeService({
    creation,
    grades,
    lessons,
    subjects,
    users,
    logger,
    errors,
}: GradeServiceDependencies): GradeService {
    return {
        async create(teacher, studentId, lessonId, score) {
            if (teacher.role !== 'TEACHER')
                throw errors.forbidden('Only teachers can assign grades');
            if (!Number.isInteger(score) || score < 1 || score > 100) {
                throw errors.badRequest('Score must be an integer between 1 and 100');
            }
            const { lesson, subjectExists, teacherLeadsSubject, student } =
                await creation.loadContext(teacher.id, studentId, lessonId);
            if (!lesson) throw errors.notFound('Lesson not found');
            if (!subjectExists) throw errors.notFound('Subject not found');
            if (!teacherLeadsSubject) {
                logger.warn(
                    { teacherId: teacher.id, subjectId: lesson.subjectId },
                    'Teacher does not lead this subject'
                );
                throw errors.forbidden('Teacher does not lead this subject');
            }
            if (!student || student.role !== 'STUDENT') throw errors.notFound('Student not found');
            if (student.groupId !== lesson.groupId) {
                logger.warn({ studentId, lessonId }, 'Student is not in the lesson group');
                throw errors.forbidden('Student is not in the lesson group');
            }
            const created = await creation.insert({
                id: randomUUID(),
                studentId,
                lessonId,
                score,
                createdAt: new Date().toISOString(),
            });
            if (!created) {
                logger.warn({ studentId, lessonId }, 'Grade already exists');
                throw errors.conflict('Grade for this student and lesson already exists');
            }
            logger.info(
                { gradeId: created.id, teacherId: teacher.id, studentId, lessonId, score },
                'Grade created'
            );
            return created;
        },

        async openLesson(teacher, lessonId) {
            if (teacher.role !== 'TEACHER')
                throw errors.forbidden('Only teachers can open lessons');
            const lesson = await lessons.getById(lessonId);
            const subject = await subjects.requireTeacherOfSubject(teacher.id, lesson.subjectId);
            const students = await users.getStudentsByGroupId(lesson.groupId);
            logger.info(
                { lessonId, teacherId: teacher.id, studentCount: students.length },
                'Lesson opened'
            );
            return {
                lesson_id: lesson.id,
                date: lesson.date,
                subject_name: subject.name,
                students: students.map((student) => ({
                    student_id: student.id,
                    student_name: student.name,
                })),
            };
        },

        async listForStudent(student, subjectId, lessonId) {
            if (student.role !== 'STUDENT') throw errors.forbidden('Only students can view grades');

            if (subjectId) await subjects.getById(subjectId);
            if (lessonId) await lessons.getById(lessonId);

            return grades.findViewsByStudentId(student.id, {
                subjectId,
                lessonId,
            });
        },

        async averageForStudent(student) {
            if (student.role !== 'STUDENT')
                throw errors.forbidden('Only students can view average');
            return grades.averageByStudentId(student.id);
        },
    };
}
