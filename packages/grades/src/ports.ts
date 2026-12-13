import type { Grade, GradeFilters, GradeView, Lesson, Subject, User } from './types.js';

export interface GradeStore {
    findViewsByStudentId(studentId: string, filters?: GradeFilters): Promise<GradeView[]>;
    averageByStudentId(studentId: string): Promise<number | null>;
}

export interface GradeCreationContext {
    lesson: Lesson | undefined;
    subjectExists: boolean;
    teacherLeadsSubject: boolean;
    student: User | undefined;
}

export interface GradeCreationStore {
    loadContext(
        teacherId: string,
        studentId: string,
        lessonId: string
    ): Promise<GradeCreationContext>;
    insert(grade: Grade): Promise<Grade | undefined>;
}

export interface LessonLookup {
    getById(id: string): Promise<Lesson>;
}

export interface SubjectLookup {
    getById(id: string): Promise<Subject>;
    requireTeacherOfSubject(teacherId: string, subjectId: string): Promise<Subject>;
}

export interface UserLookup {
    getStudentsByGroupId(groupId: string): Promise<User[]>;
}

export interface GradeLogger {
    info(context: object, message: string): void;
    warn(context: object, message: string): void;
}

export interface GradeErrors {
    badRequest(message: string): Error;
    forbidden(message: string): Error;
    notFound(message: string): Error;
    conflict(message: string): Error;
}

export interface GradeServiceDependencies {
    creation: GradeCreationStore;
    grades: GradeStore;
    lessons: LessonLookup;
    subjects: SubjectLookup;
    users: UserLookup;
    logger: GradeLogger;
    errors: GradeErrors;
}
