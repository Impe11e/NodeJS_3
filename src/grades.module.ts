import { createGradeService, type GradeService } from '@journal/grades';
import { badRequest, conflict, forbidden, notFound } from './errors/appError.js';
import { getLogger } from './logger/requestContext.js';
import { gradeRepository } from './repositories/grades.repository.js';
import { lessonService } from './services/lessons.service.js';
import { subjectService } from './services/subjects.service.js';
import { userService } from './services/users.service.js';

export function createGradesModule(): GradeService {
    return createGradeService({
        creation: {
            loadContext: (teacherId, studentId, lessonId) =>
                gradeRepository.findCreationContext(teacherId, studentId, lessonId),
            insert: (grade) => gradeRepository.insert(grade),
        },
        grades: {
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
            getStudentsByGroupId: (groupId) => userService.getStudentsByGroupId(groupId),
        },
        logger: {
            info: (context, message) => getLogger().info(context, message),
            warn: (context, message) => getLogger().warn(context, message),
        },
        errors: { badRequest, forbidden, notFound, conflict },
    });
}
