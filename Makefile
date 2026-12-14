.PHONY: check test mutation lint format-check build typecheck-tests smoke-test clean install proxy-up proxy-down up down logs db-port url load-data load-down load load-calibrate profile

BRANCH := $(shell git rev-parse --abbrev-ref HEAD)
SLUG := $(shell echo '$(BRANCH)' | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$$//' | cut -c1-40)
export COMPOSE_PROJECT_NAME := node3-$(SLUG)
export APP_HOST := $(SLUG).node3.localhost
export GIT_COMMIT_SHA := $(shell git rev-parse HEAD)
LOAD_COMPOSE_FILES ?= -f docker-compose.load.yml
LOAD_COMPOSE := docker compose -p node3-load $(LOAD_COMPOSE_FILES)

# Запуск усіх перевірок якості коду та тестів
check: install format-check lint build typecheck-tests test

# Запуск автотестів
test:
	npm run test:all

# Мутаційне тестування
mutation:
	npm run test:mutation

# Перевірка форматування
format-check:
	npm run format:check

# Перевірка лінтера
lint:
	npm run lint

# Симуляція збірки (перевірка синтаксису)
build:
	npm run build

typecheck-tests:
	npm run typecheck:tests

# Smoke-тест для перевірки базової працездатності
smoke-test:
	npm run test:smoke

# Встановлення залежностей
install:
	npm ci

proxy-up:
	docker compose -p traefik -f docker-compose.proxy.yml up -d

proxy-down:
	docker compose -p traefik -f docker-compose.proxy.yml down

up: proxy-up
	docker compose up -d --build --wait app
	@echo "App: http://$(APP_HOST)"
	@echo "DB:  $$(docker compose port db 5432)"

down:
	docker compose down

clean:
	docker compose down -v

logs:
	docker compose logs -f app

db-port:
	@docker compose port db 5432

url:
	@echo "http://$(APP_HOST)"

load-data:
	$(LOAD_COMPOSE) up -d --build --wait app
	$(LOAD_COMPOSE) exec -T db psql -U journal -d journal_load -v ON_ERROR_STOP=1 < load/generate-data.sql
	mkdir -p reports/load
	$(LOAD_COMPOSE) exec -T db psql -U journal -d journal_load -v ON_ERROR_STOP=1 -tAq < load/export-fixture.sql > reports/load/fixture.json.tmp
	mv reports/load/fixture.json.tmp reports/load/fixture.json

load-down:
	$(LOAD_COMPOSE) down

load:
	node scripts/run-load.mjs

load-calibrate:
	node scripts/run-load.mjs calibrate

profile:
	node scripts/run-load.mjs profile
