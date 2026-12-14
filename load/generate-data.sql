\set ON_ERROR_STOP on

BEGIN;

DO $$
BEGIN
    IF current_database() <> 'journal_load' THEN
        RAISE EXCEPTION 'load data can only be generated in journal_load, current database: %', current_database();
    END IF;
END
$$;

TRUNCATE TABLE grades, lessons, teacher_subjects, users, subjects, groups CASCADE;

INSERT INTO groups (id, name)
SELECT md5('load-group-' || g)::uuid, 'Група ' || lpad(g::text, 2, '0')
FROM generate_series(1, 26) AS g;

INSERT INTO subjects (id, name)
SELECT md5('load-subject-' || j)::uuid, 'Предмет ' || lpad(j::text, 2, '0')
FROM generate_series(1, 12) AS j;

INSERT INTO users (id, name, role, group_id)
SELECT md5('load-teacher-' || t)::uuid, 'Вчитель ' || lpad(t::text, 2, '0'), 'TEACHER', NULL
FROM generate_series(1, 40) AS t;

INSERT INTO users (id, name, role, group_id)
SELECT
    md5('load-student-' || s)::uuid,
    'Студент ' || lpad(s::text, 3, '0'),
    'STUDENT',
    md5('load-group-' || ((s - 1) / 30 + 1))::uuid
FROM generate_series(1, 780) AS s;

INSERT INTO teacher_subjects (teacher_id, subject_id)
SELECT md5('load-teacher-' || t)::uuid, md5('load-subject-' || ((t - 1) % 12 + 1))::uuid
FROM generate_series(1, 40) AS t;

INSERT INTO lessons (id, group_id, subject_id, date)
SELECT
    md5('load-lesson-' || g || '-' || j || '-' || n)::uuid,
    md5('load-group-' || g)::uuid,
    md5('load-subject-' || j)::uuid,
    TIMESTAMPTZ '2026-09-01 08:00:00+00' + (n - 1) * INTERVAL '7 days' + (j - 1) * INTERVAL '1 hour'
FROM generate_series(1, 26) AS g, generate_series(1, 12) AS j, generate_series(1, 36) AS n;

INSERT INTO grades (id, student_id, lesson_id, score, created_at)
SELECT
    md5('load-grade-' || s || '-' || j || '-' || n)::uuid,
    md5('load-student-' || s)::uuid,
    md5('load-lesson-' || ((s - 1) / 30 + 1) || '-' || j || '-' || n)::uuid,
    1 + (s * 31 + ((j - 1) * 36 + n) * 17) % 100,
    TIMESTAMPTZ '2026-09-01 10:00:00+00' + (n - 1) * INTERVAL '7 days' + (j - 1) * INTERVAL '1 hour'
FROM generate_series(1, 780) AS s, generate_series(1, 12) AS j, generate_series(1, 36) AS n
WHERE (s + (j - 1) * 36 + n) % 10 <> 0;

COMMIT;

ANALYZE groups, subjects, users, teacher_subjects, lessons, grades;

SELECT
    (SELECT count(*) FROM groups) AS groups,
    (SELECT count(*) FROM subjects) AS subjects,
    (SELECT count(*) FROM users WHERE role = 'TEACHER') AS teachers,
    (SELECT count(*) FROM users WHERE role = 'STUDENT') AS students,
    (SELECT count(*) FROM teacher_subjects) AS teacher_subjects,
    (SELECT count(*) FROM lessons) AS lessons,
    (SELECT count(*) FROM grades) AS grades,
    780 * 432 - (SELECT count(*) FROM grades) AS free_pairs;
