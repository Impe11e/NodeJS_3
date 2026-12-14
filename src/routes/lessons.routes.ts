import type { GradeService } from '@journal/grades';
import type { FastifyPluginAsync } from 'fastify';
import { authenticateUser } from '../middleware/authenticateUserHook.js';
import { lessonParamsSchema } from '../schemas/grades.schema.js';

interface LessonParams {
    lessonId: string;
}

interface LessonsRoutesOptions {
    gradeService: GradeService;
}

const lessonsRoutes: FastifyPluginAsync<LessonsRoutesOptions> = async (app, { gradeService }) => {
    app.addHook('onRequest', authenticateUser);

    app.get<{ Params: LessonParams }>(
        '/lessons/:lessonId',
        { schema: lessonParamsSchema },
        async (request) => gradeService.openLesson(request.user, request.params.lessonId)
    );
};

export default lessonsRoutes;
