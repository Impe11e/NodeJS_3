# Пайплайн перевірок якості коду (Quality Checks)

Цей документ визначає регламент перевірок якості коду, синтаксису, стабільності та працездатності застосунку. Пайплайн ділиться на 4 рівні: від локальних перевірок при коміті до CI у GitHub Actions, без якого мердж у main неможливий.

---

## 1. Рівень 1: Автоматичні перевірки при коміті (pre-commit)

Перевірки виконуються автоматично інструментом **Husky** із залученням **lint-staged**. Вони застосовуються виключно до файлів, доданих до Git Staging Area (`git add`), що забезпечує швидкість виконання.

### Мета

Запобігти потраплянню неформатованого коду та синтаксичних помилок у стаж репозиторію.

### Інструменти та CLI-команди

- **Форматування коду (Prettier):**

    ```bash
    npx prettier --check <staged_files>
    ```

    _(Автоматичне виправлення стилю перед перевіркою: `npx prettier --write <staged_files>`)_

- **Лінтинг та аналіз коду (ESLint):**
    ```bash
    npx eslint <staged_files>
    ```

---

## 2. Рівень 2: Автоматичні перевірки при публікації (pre-push)

Перевірки виконуються інструментом **Husky** безпосередньо перед відправкою комітів у віддалений репозиторій (`git push`).

### Мета

Запобігти завантаженню зламаного коду, помилок збірки або непрацездатного застосунку у віддалені гілки.

### Складові та CLI-команди

1. **Build Check (Перевірка компіляції / збірки):**

    ```bash
    npm run build
    ```

2. **Smoke Test (Перевірка базової працездатності):**
    ```bash
    npm run test:smoke
    ```

---

## 3. Рівень 3: Повний цикл перевірок

Призначений для локального запуску розробником перед створенням Pull Request, а також для виконання у CI/CD середовищах на чистій копії репозиторію (`git clone` + `npm install`).

### Мета

Комплексна валідація всього коду та бізнес-логіки проєкту згідно з Definition of Done.

### Команди запуску

- **Запуск автотестів (`npm run test:all`, обгортка `make test`):**

    ```bash
    npm run test:all          # або make test: unit + integration з покриттям, потім e2e
    npm run test:integration  # лише інтеграційні, без покриття
    npm run test:e2e          # лише e2e: тестова БД + контейнер застосунку
    npm test                  # unit + smoke, без Docker
    ```

    `test:all`, `test:integration` і `test:e2e` потребують Docker: `scripts/run-tests.mjs` піднімає оточення з `docker-compose.test.yml` і видаляє його після тестів.

- **Мутаційне тестування (`npm run test:mutation`, обгортка `make mutation`):**
  Stryker мутує бібліотеку `packages/grades/src/**`, мутантів вбивають її тести (`packages/grades/tests`). Звіт — у `reports/mutation/`, класифікація вижилих — у `docs/mutation-report.md`. Mutation score нижче 80 % — команда завершується з помилкою.

    ```bash
    npm run test:mutation   # або make mutation
    ```

- **Повна перевірка проєкту (`make check`):**
  Послідовно встановлює залежності, перевіряє форматування й лінтер, збирає проєкт, перевіряє типи тестів і запускає `npm run test:all`. Це ті самі перевірки, що в CI. Повинна проходити з нульовим кодом помилки (`exit 0`).

    ```bash
    make check
    ```

    _Еквівалент:_

    ```bash
    npm ci && npm run format:check && npm run lint && npm run build && npm run typecheck:tests && npm run test:all
    ```

---

## 4. Рівень 4: CI у GitHub Actions

### Job-и

| Job       | Коли               | Команди                                                                                    |
| --------- | ------------------ | ------------------------------------------------------------------------------------------ |
| `checks`  | PR і push у `main` | `npm run format:check`, `npm run lint`, `npm run build`, `npm run typecheck:tests`         |
| `tests`   | PR і push у `main` | `make test` (unit + інтеграційні з покриттям, потім E2E у Docker)                          |
| `commits` | лише PR            | `npx commitlint --from <база PR> --to <голова PR>`: кожен коміт PR за conventional commits |
| `deploy`  | лише push у `main` | після зелених `checks` і `tests`: образ у GHCR, deploy hook Render, перевірка `/version`   |

Правила commitlint — [`commitlint.config.js`](../commitlint.config.js) (`@commitlint/config-conventional`). Перевіряються лише коміти PR, а не вся історія.

### Обов'язкові перевірки

У правилах захисту `main` обов'язкові `checks`, `tests` і `commits`: мердж лише через PR і лише коли всі три зелені; force push і видалення `main` заборонені. `deploy` не обов'язковий, бо на PR не запускається.

Будь-яке порушення (стиль, лінт, збірка, типи, тести, повідомлення коміту) робить CI червоним.
