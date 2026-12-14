\set ON_ERROR_STOP on

SELECT
    md5('load-student-1')::uuid AS student,
    md5('load-group-1')::uuid AS group_id,
    md5('load-subject-1')::uuid AS subject,
    md5('load-lesson-1-1-1')::uuid AS lesson
\gset

\echo '== gradesBySubject: оцінки студента з предмета'
EXPLAIN (ANALYZE, BUFFERS)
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
WHERE g.student_id = :'student'
AND s.id = :'subject'
ORDER BY g.created_at, g.id;

\echo '== lessonRoster: студенти групи заняття'
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, name, role, group_id
FROM users
WHERE role = 'STUDENT' AND group_id = :'group_id'
ORDER BY name, id;

\echo '== average: середній бал студента'
EXPLAIN (ANALYZE, BUFFERS)
SELECT ROUND(AVG(score)::numeric, 2)::text AS average_score
FROM grades WHERE student_id = :'student';

\echo '== gradesByLesson: оцінка студента за заняття'
EXPLAIN (ANALYZE, BUFFERS)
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
WHERE g.student_id = :'student'
AND l.id = :'lesson'
ORDER BY g.created_at, g.id;
