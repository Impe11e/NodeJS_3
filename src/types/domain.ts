export type Role = 'STUDENT' | 'TEACHER';

export interface Group {
    id: string;
    name: string;
}

export interface User {
    id: string;
    name: string;
    role: Role;
    groupId: string | null;
}

export interface Subject {
    id: string;
    name: string;
}

export interface Lesson {
    id: string;
    groupId: string;
    subjectId: string;
    date: string;
}

export type { Grade, GradeView, LessonRoster } from '@journal/grades';
