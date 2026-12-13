import type { GradeCreationContext } from '@journal/grades';
import { query, queryOnce } from '../db/database.js';
import { sql } from '../db/sql.js';
import type { Grade, GradeView, User } from '../types/domain.js';

interface GradeRow {
    id: string;
    student_id: string;
    lesson_id: string;
    score: number;
    created_at: string;
}

interface GradeWithDetailsRow {
    grade_id: string;
    score: number;
    created_at: string;
    lesson_id: string;
    lesson_date: string;
    subject_id: string;
    subject_name: string;
}

interface CreationContextRow {
    lesson_id: string | null;
    lesson_group_id: string | null;
    lesson_subject_id: string | null;
    lesson_date: string | null;
    subject_exists: boolean;
    teacher_leads_subject: boolean;
    student_id: string | null;
    student_name: string | null;
    student_role: User['role'] | null;
    student_group_id: string | null;
}

function mapCreationContext(row: CreationContextRow): GradeCreationContext {
    return {
        lesson:
            row.lesson_id === null
                ? undefined
                : {
                      id: row.lesson_id,
                      groupId: row.lesson_group_id as string,
                      subjectId: row.lesson_subject_id as string,
                      date: new Date(row.lesson_date as string).toISOString(),
                  },
        subjectExists: row.subject_exists,
        teacherLeadsSubject: row.teacher_leads_subject,
        student:
            row.student_id === null
                ? undefined
                : {
                      id: row.student_id,
                      name: row.student_name as string,
                      role: row.student_role as User['role'],
                      groupId: row.student_group_id,
                  },
    };
}

function mapGrade(row: GradeRow): Grade {
    return {
        id: row.id,
        studentId: row.student_id,
        lessonId: row.lesson_id,
        score: row.score,
        createdAt: new Date(row.created_at).toISOString(),
    };
}

export const gradeRepository = {
    async findByStudentId(studentId: string): Promise<Grade[]> {
        const result = await query<GradeRow>(
            sql`SELECT id, student_id, lesson_id, score, created_at
                FROM grades WHERE student_id = ${studentId} ORDER BY created_at, id`
        );
        return result.rows.map(mapGrade);
    },
    async averageByStudentId(studentId: string): Promise<number | null> {
        const result = await query<{ average_score: string | null }>(
            sql`SELECT ROUND(AVG(score)::numeric, 2)::text AS average_score
                FROM grades WHERE student_id = ${studentId}`
        );
        return result.rows[0]?.average_score === null || result.rows[0]?.average_score === undefined
            ? null
            : Number(result.rows[0].average_score);
    },
    async findCreationContext(
        teacherId: string,
        studentId: string,
        lessonId: string
    ): Promise<GradeCreationContext> {
        const result = await query<CreationContextRow>(sql`
            SELECT
                l.id AS lesson_id,
                l.group_id AS lesson_group_id,
                l.subject_id AS lesson_subject_id,
                l.date AS lesson_date,
                s.id IS NOT NULL AS subject_exists,
                ts.teacher_id IS NOT NULL AS teacher_leads_subject,
                u.id AS student_id,
                u.name AS student_name,
                u.role AS student_role,
                u.group_id AS student_group_id
            FROM (VALUES (1)) AS request (one)
            LEFT JOIN lessons l ON l.id = ${lessonId}
            LEFT JOIN subjects s ON s.id = l.subject_id
            LEFT JOIN teacher_subjects ts
                ON ts.subject_id = l.subject_id AND ts.teacher_id = ${teacherId}
            LEFT JOIN users u ON u.id = ${studentId}
        `);
        return mapCreationContext(result.rows[0]);
    },
    async insert(grade: Grade): Promise<Grade | undefined> {
        const result = await queryOnce<GradeRow>(
            sql`INSERT INTO grades (id, student_id, lesson_id, score, created_at)
                VALUES (${grade.id}, ${grade.studentId}, ${grade.lessonId}, ${grade.score}, ${grade.createdAt})
                ON CONFLICT (student_id, lesson_id) DO NOTHING
                RETURNING id, student_id, lesson_id, score, created_at`
        );
        return result.rows[0] ? mapGrade(result.rows[0]) : undefined;
    },
    async findViewsByStudentId(
        studentId: string,
        filters?: { subjectId?: string; lessonId?: string }
    ): Promise<GradeView[]> {
        const subjectFilter = filters?.subjectId ? sql`AND s.id = ${filters.subjectId}` : sql``;
        const lessonFilter = filters?.lessonId ? sql`AND l.id = ${filters.lessonId}` : sql``;

        const result = await query<GradeWithDetailsRow>(sql`
            SELECT
                g.id AS grade_id,
                g.score AS score,
                g.created_at AS created_at,
                l.id AS lesson_id,
                l.date AS lesson_date,
                s.id AS subject_id,
                s.name AS subject_name
            FROM grades g
            JOIN lessons l ON g.lesson_id = l.id
            JOIN subjects s ON l.subject_id = s.id
            WHERE g.student_id = ${studentId}
            ${subjectFilter}
            ${lessonFilter}
            ORDER BY g.created_at, g.id
        `);

        return result.rows.map((row) => ({
            grade_id: row.grade_id,
            score: row.score,
            created_at: new Date(row.created_at).toISOString(),
            lesson_date: new Date(row.lesson_date).toISOString(),
            subject_name: row.subject_name,
        }));
    },
};
