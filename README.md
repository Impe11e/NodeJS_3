# Електронний журнал

«Електронний журнал» — навчальний бекенд-застосунок для обліку оцінок студентів. Система дозволяє викладачам виставляти оцінки за заняття з власних предметів, а студентам — переглядати свої оцінки та середній бал.

---

## Стек технологій

- Node.js 22, Fastify, TypeScript
- PostgreSQL (драйвер `pg`), власний раннер міграцій
- Docker, Docker Compose
- Traefik - reverse proxy, маршрутизація за hostname
- Vitest — тести та покриття
- Stryker — мутаційне тестування
- k6 — навантажувальне тестування
- ESLint — лінтер
- Prettier — форматер
- Husky + lint-staged — git hooks
- GitHub Actions + commitlint — CI і перевірка conventional commits
- GHCR, Render, Neon — образ, staging і база staging

---

## Архітектура та принципи

Застосунок спроєктовано за принципом **шаруватої архітектури (Layered Architecture / Package-by-Layer)**:

- **Поділ за шарами відповідальності:** Код структуровано за тришаровою схемою `routes` $\rightarrow$ `services` $\rightarrow$ `repositories`.
    - `src/routes/` — обробка HTTP-запитів Fastify, маршрутизація, перевірка заголовків та повернення JSON-відповідей.
    - `src/services/` — централізована бізнес-логіка застосунку та перевірка правил доступу.
    - `src/repositories/` — шар доступу до даних (PostgreSQL).
- **Ізоляція шарів:** Шар `routes` викликає тільки відповідний `service`, а `service` звертається до `repository`. Прямий доступ з контролерів до баз даних заборонений.
- **Модуль оцінок - окрема бібліотека** `packages/grades` (`@journal/grades`, npm workspace) з DI через інтерфейси ([ADR-0012](./docs/adr/0012-extract-grades-module-with-di.md)):
    - бібліотека містить бізнес-логіку оцінок (`createGradeService(deps)`) і типізований публічний контракт: доменні типи та порти - доступ до даних, логер, помилки;
    - бібліотека не знає про `pg`, Fastify і логер застосунку: у її `package.json` немає залежностей, назовні відкрито лише `.` (`exports`), а ESLint забороняє в ній імпорти `pg`, `fastify`, `pino`, `dotenv` і будь-що поза пакетом;
    - реалізації портів на pg передає застосунок у [`src/grades.module.ts`](./src/grades.module.ts) (composition root).

## Запуск та перевірка

```bash
git clone https://github.com/Impe11e/NodeJS_3.git
cd NodeJS_3
```

### Варіант 1: Docker

Потрібні Docker і Docker Compose. Локальний PostgreSQL не потрібен.

```bash
make up
```

```text
App: http://<гілка>.node3.localhost
DB:  127.0.0.1:<випадковий порт>
```

Наприклад, для гілки `feature-branch` — `http://feature-branch.node3.localhost`. Порт БД обирає Docker, тож кілька гілок і проєктів не конфліктують між собою.

| Команда           | Що робить                                      |
| ----------------- | ---------------------------------------------- |
| `make up`         | Зібрати й запустити оточення поточної гілки    |
| `make down`       | Зупинити оточення гілки (дані БД зберігаються) |
| `make clean`      | Зупинити оточення гілки та видалити її БД      |
| `make logs`       | Логи застосунку                                |
| `make db-port`    | Показати порт БД гілки                         |
| `make url`        | Показати адресу застосунку                     |
| `make proxy-down` | Зупинити Traefik                               |

Панель Traefik зі списком маршрутів: `http://localhost:8080`.

### Варіант 2: локально

Потрібен запущений PostgreSQL.

```bash
npm install
cp .env.example .env        # Windows: copy .env.example .env
```

Задайте параметри в `.env`:

```env
DATABASE_URL=postgres://db_user:db_password@localhost:5432/database_name
PORT=3000
LOG_LEVEL=info
```

Далі:

```bash
npm run db:migrate
npm run db:seed
npm run dev
```

`npm run db:migrate` застосовує всі кроки міграцій: структуру, дані й індекси. `npm run dev` і `npm start` теж мігрують самі: структуру до старту сервера, дані й індекси у фоні після нього. Тому `db:migrate` потрібен лише перед `db:seed` на порожній БД. Seed під час старту не виконується.

## Перевірка коду та запуск тестів

```bash
make check                  # усе разом: npm ci, форматування, лінтер, збірка, npm run test:all
```

### Тести

```bash
npm test                    # unit + smoke, без Docker
npm run test:integration    # інтеграційні з реальним PostgreSQL
npm run test:e2e            # сценарій через HTTP до контейнера застосунку
npm run test:all            # unit + integration з покриттям, потім e2e (або make test)
npm run test:mutation       # Stryker для packages/grades, поріг 80 % (або make mutation)
npm run typecheck:tests     # перевірка типів у тестах
```

Unit-тести включають тести бібліотеки `packages/grades/tests` (з фейками портів, без БД). `test:integration`, `test:e2e` і `test:all` потребують Docker: [`scripts/run-tests.mjs`](./scripts/run-tests.mjs) піднімає оточення з [`docker-compose.test.yml`](./docker-compose.test.yml), запускає тести й завжди його прибирає. Звіт мутацій - [docs/mutation-report.md](./docs/mutation-report.md).

## Навантаження і профілювання

Методика - [spec.md §8](./spec.md), інструменти - [ADR-0011](./docs/adr/0011-load-testing-and-profiling-tools.md), результати - [docs/performance-report.md](./docs/performance-report.md).

Потрібен лише Docker (k6 запускається в контейнері). Перед замірами варто перевести машину в режим живлення `performance` (`powerprofilesctl set performance`): режим живлення - змінна, що впливає на CPU, тому порівнюються лише прогони в `performance` (режим пишеться у звіт).

| Команда               | Що робить                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make load-calibrate` | Сходинки швидкості для сценарію `mixed`: знаходить межу без помилок і пропущених ітерацій                                                          |
| `make load`           | Навантаження з фіксованою швидкістю з `load/load.config.json` (R = 840), 3 повтори всіх сценаріїв: p50/p95/p99, CPU, RAM, розкид, SHA з `/version` |
| `make profile`        | Той самий прогін із профайлером: CPU-профіль, event loop, пул з'єднань, `pg_stat_statements`, WAL, `EXPLAIN (ANALYZE, BUFFERS)`                    |
| `make load-down`      | Зупинити контейнери навантаження                                                                                                                   |

Окреме оточення (`docker-compose.load.yml`, проєкт `node3-load`, БД `journal_load`) не чіпає БД гілки. Дані перестворюються перед кожним прогоном ([`load/generate-data.sql`](./load/generate-data.sql)). Звіти пишуться в `reports/load/<дата>/` (не в git).

## CI/CD і staging

Staging: **https://nodejs-3-staging.onrender.com** (`GET /version` — SHA задеплоєного коміту, `GET /health` — готовність). Безкоштовний сервіс Render засинає без запитів, тож перший запит після паузи може тривати до хвилини.

### CI

Workflow [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) запускається на кожен PR у main і на push у main.

### CD

```text
push у main → checks + tests → docker build (GIT_COMMIT_SHA = SHA коміту)
  → push ghcr.io/impe11e/nodejs_3:<sha> → deploy hook Render з imgURL цього образу
  → Render запускає контейнер: міграції структури → listen → /health = 200 → трафік на нову версію
  → job чекає, поки /version поверне <sha>, і перевіряє /health = 200 (ліміт 17 хв)
```

- `DATABASE_URL` staging (пряме, не pooled посилання Neon з `sslmode=require`) зберігається лише в Render.
- У GitHub, в оточенні `staging`: секрет `RENDER_DEPLOY_HOOK_URL` і змінна `STAGING_URL`.
- Поки нова версія не пройшла `/health`, трафік іде на попередню.

### Seed на staging

Лише вручну, ніколи з CI:

```bash
DATABASE_URL='<посилання Neon>' npm run db:seed
```

### Відкат

Повторно викликати deploy hook з образом попереднього коміту (тег — його SHA, значення `imgURL` URL-закодоване):

```bash
curl -fsS -o /dev/null "$RENDER_DEPLOY_HOOK_URL&imgURL=ghcr.io%2Fimpe11e%2Fnodejs_3%3A<sha>"
```

## Структура репозиторію

```text
node3/
├── .github/
│   └── workflows/
│       └── ci.yml              # CI (checks, tests, commits) і CD на staging (deploy)
├── .husky/                     # Git-хуки (pre-commit, pre-push)
├── ai/                         # Матеріали та історія роботи з ШІ
│   ├── lab1/
│   │   └── prompts.md          # Логи та промпти взаємодії з ШІ
│   ├── lab2/
│   │   └── prompts.md
│   ├── lab3/
│   │   └── prompts.md
│   ├── lab4/
│   │   └── prompts.md
│   └── lab5/
│       └── prompts.md
├── db/                         # База даних: міграції та скрипти
│   ├── migrations/
│   │   ├── schema/             # Структура: у транзакції, до старту сервера
│   │   │   └── 001_initial.sql
│   │   ├── data/               # Оновлення даних: у фоні після старту
│   │   └── indexes/            # Індекси CREATE INDEX CONCURRENTLY: у фоні після старту
│   │       ├── 001_lessons_subject_id_idx.sql
│   │       └── 002_grades_student_id_idx.sql
│   ├── clear.sql               # Скрипт очищення таблиць
│   └── seed.sql                # Початкові дані для заповнення (seed), лише вручну
├── docs/                       # Проєктна документація
│   ├── adr/                    # Архітектурні рішення (Architectural Decision Records)
│   │   ├── 0001-use-layered-architecture.md
│   │   ├── 0002-use-x-user-id-header.md
│   │   ├── 0003-use-postgresql.md
│   │   ├── 0004-use-eslint-prettier-husky.md
│   │   ├── 0005-use-raw-sql-over-orm.md
│   │   ├── 0006-use-vitest-over-jest.md
│   │   ├── 0007-use-docker-compose-for-test-environment.md
│   │   ├── 0008-migration-runner-and-steps.md
│   │   ├── 0009-use-github-actions-for-ci.md
│   │   ├── 0010-staging-on-render-with-neon.md
│   │   ├── 0011-load-testing-and-profiling-tools.md
│   │   └── 0012-extract-grades-module-with-di.md
│   ├── diagrams/               # Архітектурні діаграми
│   │   └── er/
│   │       └── ER_Nodejs3.drawio.png
│   ├── api.md                  # Документація API ендпоінтів
│   ├── mutation-report.md      # Звіт мутаційного тестування
│   └── performance-report.md   # Звіт про продуктивність: базова лінія, профіль, вузькі місця, до/після
├── load/                       # Навантаження і профілювання
│   ├── k6/
│   │   └── scenarios.js        # Сценарії k6: mixed і окремі ендпоінти, фіксована швидкість
│   ├── profiler/
│   │   └── preload.mjs         # Метрики event loop, пам'яті й пулу з'єднань для make profile
│   ├── explain-create-grade.sql # EXPLAIN (ANALYZE, BUFFERS) запитів POST /grades
│   ├── explain-reads.sql       # EXPLAIN (ANALYZE, BUFFERS) головних запитів читань
│   ├── export-fixture.sql      # Id студентів, вчителів, занять і вільних пар для k6
│   ├── generate-data.sql       # Детерміновані дані навантаження (лише БД journal_load)
│   └── load.config.json        # Швидкість, прогрів, вимір, повтори, seed, сходинки калібрування
├── packages/
│   └── grades/                 # Бібліотека модуля оцінок @journal/grades (npm workspace, DI)
│       ├── src/
│       │   ├── grade.service.ts # createGradeService(deps): бізнес-логіка оцінок
│       │   ├── index.ts        # Публічний контракт бібліотеки
│       │   ├── ports.ts        # Інтерфейси залежностей: сховища, пошук, логер, помилки
│       │   └── types.ts        # Доменні типи бібліотеки
│       ├── tests/
│       │   ├── fakes.ts        # Фейкові реалізації портів
│       │   ├── fixtures.ts     # Тестові дані
│       │   └── grade.service.test.ts # Тести бібліотеки без БД
│       ├── package.json        # Без залежностей; exports лише "."
│       └── tsconfig.json
├── scripts/
│   ├── run-load.mjs            # make load / load-calibrate / profile: дані, k6, docker stats, звіти
│   └── run-tests.mjs           # Тестове оточення в Docker: БД, міграція, тести, застосунок для E2E, прибирання
├── src/                        # Вихідний код бекенду (TypeScript)
│   ├── db/
│   │   ├── database.ts         # Пул PostgreSQL: initDatabase, query, queryOnce, ретраї, ping
│   │   ├── migrator.ts         # Раннер міграцій: schema_migrations, advisory lock, кроки schema / data / indexes
│   │   ├── runMigrations.ts    # CLI усіх кроків міграцій (db:migrate)
│   │   ├── runSqlFile.ts       # Утиліта для виконання SQL-файлів (db:seed, db:clear)
│   │   └── sql.ts              # Tagged template sql`...` для параметризованих запитів
│   ├── errors/
│   │   └── appError.ts         # Кастомний клас бізнес-помилок з HTTP-статусами
│   ├── logger/
│   │   └── requestContext.ts   # AsyncLocalStorage: getLogger() з reqId поточного запиту
│   ├── middleware/
│   │   ├── authenticateUserHook.ts # Хук перевірки заголовоку X-User-Id
│   │   └── globalErrorHandler.ts   # Глобальний обробник помилок
│   ├── repositories/           # Шар доступу до даних (SQL-запити)
│   │   ├── grades.repository.ts
│   │   ├── health.repository.ts
│   │   ├── lessons.repository.ts
│   │   ├── subjects.repository.ts
│   │   └── users.repository.ts
│   ├── routes/                 # HTTP-маршрути Fastify
│   │   ├── grades.routes.ts
│   │   └── lessons.routes.ts
│   ├── schemas/                # Схеми валідації вхідних даних (Fastify schemas)
│   │   ├── grades.schema.ts
│   │   └── uuid.schema.ts      # Канонічний шаблон UUID для id у тілі, path і query
│   ├── services/               # Бізнес-логіка та оркестрація (логіка оцінок - у packages/grades)
│   │   ├── health.service.ts
│   │   ├── lessons.service.ts
│   │   ├── subjects.service.ts
│   │   └── users.service.ts
│   ├── types/
│   │   └── domain.ts           # Доменні типи та інтерфейси TypeScript
│   ├── app.ts                  # Ініціалізація та конфігурація Fastify
│   ├── grades.module.ts        # Composition root: збирає @journal/grades з реалізаціями на pg
│   └── server.ts               # Точка входу (запуск HTTP-сервера)
├── tests/                      # Тести (Vitest), не входять у збірку dist
│   ├── e2e/
│   │   └── grading-flow.test.ts    # Сценарій через HTTP до контейнера застосунку, /version, /health
│   ├── helpers/
│   │   ├── db.ts               # Пул тестової БД, очищення, знімок таблиць, expectDatabaseUnchanged
│   │   └── factory.ts          # Створення тестових даних (групи, користувачі, предмети, заняття, оцінки)
│   ├── integration/
│   │   ├── helpers/
│   │   │   └── app.ts          # Застосунок через app.inject, X-User-Id, спільні випадки 400/401
│   │   ├── http.average.test.ts        # GET /grades/average
│   │   ├── http.create-grade.test.ts   # POST /grades
│   │   ├── http.db-unavailable.test.ts # 503 при недоступній БД
│   │   ├── http.health.test.ts         # GET /health
│   │   ├── http.list-grades.test.ts    # GET /grades
│   │   ├── http.open-lesson.test.ts    # GET /lessons/:lessonId
│   │   ├── migrator.test.ts            # Раннер міграцій: порядок, блокування, відкат, індекси
│   │   ├── repositories.test.ts        # Репозиторії з реальним PostgreSQL
│   │   └── setup.ts            # Підключення до БД і очищення перед кожним тестом
│   ├── smoke/
│   │   └── app.smoke.test.ts   # Smoke-тест (GET /version)
│   ├── unit/
│   │   └── database.test.ts    # Ретраї та 503 у db/database.ts (pg замокано)
│   └── tsconfig.json           # Перевірка типів тестів (npm run typecheck:tests)
├── standards/                  # Стандарти розробки та чеклисти
│   ├── adr_format.md
│   ├── checks.md
│   ├── definition_of_done.md
│   └── spec_format.md
├── .dockerignore               # Файли, що не потрапляють у Docker-образ
├── .env.example                # Шаблон змінних середовища
├── .gitattributes              # Закінчення рядків LF для всіх текстових файлів
├── .gitignore                  # Ігноровані Git файли
├── .nvmrc                      # Версія Node (22) для локальної розробки й CI
├── .prettierrc                 # Налаштування форматування Prettier
├── audit.md                    # Звіт з архітектурного аудиту
├── commitlint.config.js        # Правила conventional commits для commitlint
├── docker-compose.load.yml     # Оточення навантаження: app, db journal_load, k6 (проєкт node3-load)
├── docker-compose.profile.yml  # Застосунок із профайлером для make profile
├── docker-compose.profile-db.yml # Postgres із pg_stat_statements і track_wal_io_timing, лише для make profile
├── docker-compose.proxy.yml    # Спільний Traefik-проксі для всіх гілок (порт 80)
├── docker-compose.test.yml     # Тестове оточення: db на tmpfs і app для E2E, без Traefik
├── docker-compose.yml          # Оточення гілки: db, migrate, seed, app
├── Dockerfile                  # Двоетапна збірка образу застосунку, HEALTHCHECK на /health
├── eslint.config.js            # Конфігурація лінтера ESLint
├── Makefile                    # Команди автоматизації (`make check`, `make up`, тощо)
├── package-lock.json           # Фіксація версій пакетів npm
├── package.json                # Залежності та npm-скрипти
├── README.md                   # Головна документація проєкту
├── spec.md                     # Інженерна специфікація проєкту
├── stryker.config.json         # Конфігурація мутаційного тестування (Stryker)
├── tsconfig.json               # Конфігурація компілятора TypeScript
└── vitest.config.ts            # Конфігурація Vitest: проєкти тестів, покриття й пороги
```

## Інші документи

- [spec.md - інженерний опис](./spec.md)
- [docs/api.md - документація API](./docs/api.md)
- [docs/adr - архітектурні рішення](./docs/adr/)
- [docs/mutation-report.md - звіт мутаційного тестування](./docs/mutation-report.md)
- [docs/performance-report.md - звіт про продуктивність](./docs/performance-report.md)
- [docs/diagrams - діаграми](./docs/diagrams/)
- [audit.md - звіт з архітектурного аудиту](./audit.md)
- [standards - стандарти розробки](./standards/)
