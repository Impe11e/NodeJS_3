import type { Grade, GradeFilters, GradeView, Lesson, Subject, User } from './types.js';

export interface GradeStore {
    insert(grade: Grade): Promise<Grade | undefined>;
    findViewsByStudentId(studentId: string, filters?: GradeFilters): Promise<GradeView[]>;
    averageByStudentId(studentId: string): Promise<number | null>;
}

export interface LessonLookup {
    getById(id: string): Promise<Lesson>;
}

export interface SubjectLookup {
    getById(id: string): Promise<Subject>;
    requireTeacherOfSubject(teacherId: string, subjectId: string): Promise<Subject>;
}

export interface UserLookup {
    requireStudent(id: string): Promise<User>;
    getStudentsByGroupId(groupId: string): Promise<User[]>;
}

export interface GradeLogger {
    info(context: object, message: string): void;
    warn(context: object, message: string): void;
}

export interface GradeErrors {
    badRequest(message: string): Error;
    forbidden(message: string): Error;
    conflict(message: string): Error;
}

export interface GradeServiceDependencies {
    grades: GradeStore;
    lessons: LessonLookup;
    subjects: SubjectLookup;
    users: UserLookup;
    logger: GradeLogger;
    errors: GradeErrors;
}
