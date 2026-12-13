import { createGradeService, type GradeService } from '@journal/grades';
import { withTransaction } from './db/database.js';
import { badRequest, conflict, forbidden } from './errors/appError.js';
import { getLogger } from './logger/requestContext.js';
import { gradeRepository } from './repositories/grades.repository.js';
import { lessonService } from './services/lessons.service.js';
import { subjectService } from './services/subjects.service.js';
import { userService } from './services/users.service.js';

export function createGradesModule(): GradeService {
    return createGradeService({
        grades: {
            insert: (grade) => withTransaction((client) => gradeRepository.insert(client, grade)),
            findViewsByStudentId: (studentId, filters) =>
                gradeRepository.findViewsByStudentId(studentId, filters),
            averageByStudentId: (studentId) => gradeRepository.averageByStudentId(studentId),
        },
        lessons: {
            getById: (id) => lessonService.getById(id),
        },
        subjects: {
            getById: (id) => subjectService.getById(id),
            requireTeacherOfSubject: (teacherId, subjectId) =>
                subjectService.requireTeacherOfSubject(teacherId, subjectId),
        },
        users: {
            requireStudent: (id) => userService.requireStudent(id),
            getStudentsByGroupId: (groupId) => userService.getStudentsByGroupId(groupId),
        },
        logger: {
            info: (context, message) => getLogger().info(context, message),
            warn: (context, message) => getLogger().warn(context, message),
        },
        errors: { badRequest, forbidden, conflict },
    });
}
