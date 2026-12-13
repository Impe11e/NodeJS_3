\set ON_ERROR_STOP on

SELECT
    md5('load-teacher-1')::uuid AS teacher,
    md5('load-student-1')::uuid AS student,
    md5('load-subject-1')::uuid AS subject,
    md5('load-lesson-1-1-9')::uuid AS lesson
\gset

\echo '== 1. hook: користувач із X-User-Id (вчитель)'
EXPLAIN (ANALYZE, BUFFERS) SELECT id, name, role, group_id FROM users WHERE id = :'teacher';

\echo '== 2. заняття'
EXPLAIN (ANALYZE, BUFFERS) SELECT id, group_id, subject_id, date FROM lessons WHERE id = :'lesson';

\echo '== 3. предмет заняття'
EXPLAIN (ANALYZE, BUFFERS) SELECT id, name FROM subjects WHERE id = :'subject';

\echo '== 4. чи веде вчитель предмет'
EXPLAIN (ANALYZE, BUFFERS) SELECT 1 FROM teacher_subjects WHERE teacher_id = :'teacher' AND subject_id = :'subject';

\echo '== 5. студент'
EXPLAIN (ANALYZE, BUFFERS) SELECT id, name, role, group_id FROM users WHERE id = :'student';

\echo '== 6. INSERT оцінки (у транзакції, відкочується)'
BEGIN;
EXPLAIN (ANALYZE, BUFFERS)
INSERT INTO grades (id, student_id, lesson_id, score, created_at)
VALUES (gen_random_uuid(), :'student', :'lesson', 77, now())
ON CONFLICT (student_id, lesson_id) DO NOTHING
RETURNING id, student_id, lesson_id, score, created_at;
ROLLBACK;
