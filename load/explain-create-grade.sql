\set ON_ERROR_STOP on

SELECT
    md5('load-teacher-1')::uuid AS teacher,
    md5('load-student-1')::uuid AS student,
    md5('load-lesson-1-1-9')::uuid AS lesson
\gset

\echo '== 1. hook: користувач із X-User-Id (вчитель)'
EXPLAIN (ANALYZE, BUFFERS) SELECT id, name, role, group_id FROM users WHERE id = :'teacher';

\echo '== 2. контекст створення оцінки одним запитом (заняття, предмет, чи веде вчитель предмет, студент)'
EXPLAIN (ANALYZE, BUFFERS)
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
LEFT JOIN lessons l ON l.id = :'lesson'
LEFT JOIN subjects s ON s.id = l.subject_id
LEFT JOIN teacher_subjects ts
    ON ts.subject_id = l.subject_id AND ts.teacher_id = :'teacher'
LEFT JOIN users u ON u.id = :'student';

\echo '== 3. INSERT оцінки (у транзакції, відкочується)'
BEGIN;
EXPLAIN (ANALYZE, BUFFERS)
INSERT INTO grades (id, student_id, lesson_id, score, created_at)
VALUES (gen_random_uuid(), :'student', :'lesson', 77, now())
ON CONFLICT (student_id, lesson_id) DO NOTHING
RETURNING id, student_id, lesson_id, score, created_at;
ROLLBACK;
