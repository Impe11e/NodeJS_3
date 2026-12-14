WITH
students_json AS (
    SELECT json_agg(json_build_object('id', id, 'groupId', group_id) ORDER BY name) AS items
    FROM users
    WHERE role = 'STUDENT'
),
teachers_json AS (
    SELECT json_agg(json_build_object('id', u.id, 'subjectId', ts.subject_id) ORDER BY u.name) AS items
    FROM users u
    JOIN teacher_subjects ts ON ts.teacher_id = u.id
    WHERE u.role = 'TEACHER'
),
lessons_json AS (
    SELECT json_agg(
        json_build_object('id', id, 'groupId', group_id, 'subjectId', subject_id)
        ORDER BY group_id, subject_id, date
    ) AS items
    FROM lessons
),
subject_teachers AS (
    SELECT
        ts.subject_id,
        ts.teacher_id,
        row_number() OVER (PARTITION BY ts.subject_id ORDER BY u.name) - 1 AS position,
        count(*) OVER (PARTITION BY ts.subject_id) AS total
    FROM teacher_subjects ts
    JOIN users u ON u.id = ts.teacher_id
),
free_pairs AS (
    SELECT
        s.id AS student_id,
        l.id AS lesson_id,
        l.subject_id,
        row_number() OVER (PARTITION BY l.subject_id ORDER BY md5(s.id::text || l.id::text)) - 1 AS position,
        md5(s.id::text || l.id::text) AS sort_key
    FROM users s
    JOIN lessons l ON l.group_id = s.group_id
    WHERE s.role = 'STUDENT'
        AND NOT EXISTS (SELECT 1 FROM grades g WHERE g.student_id = s.id AND g.lesson_id = l.id)
),
free_json AS (
    SELECT json_agg(
        json_build_object('studentId', f.student_id, 'lessonId', f.lesson_id, 'teacherId', st.teacher_id)
        ORDER BY f.sort_key
    ) AS items
    FROM free_pairs f
    JOIN subject_teachers st ON st.subject_id = f.subject_id AND st.position = f.position % st.total
)
SELECT json_build_object(
    'students', (SELECT items FROM students_json),
    'teachers', (SELECT items FROM teachers_json),
    'lessons', (SELECT items FROM lessons_json),
    'freePairs', (SELECT items FROM free_json)
);
