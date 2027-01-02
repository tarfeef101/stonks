# Personal Finance Tracker — top-level Makefile
#
# Docker-only toolchain (plan §0 hard rule / user directive): every
# build/test/lint/fmt/migrate operation runs inside a container image.
# Nothing is installed on the host, nothing lands on the host PATH.
# Host prerequisite: docker + compose (already present).
#
# Toolchain images (pins mirrored in .tool-versions):
#   golang:1.27.3          backend build/test/lint/fmt
#   node:26.15.1           frontend build/lint/fmt (exact 26.x minor recorded in docs/TECH-DECISIONS.md)
#   hashicorp/terraform:1.17.1   tf-validate (pinned at step 1.1, D-017)
#   alpine:3.22            helm 4.3.1 (no official helm image; binary fetched
#                          from get.helm.sh, sha256-verified on every run)
#   ghcr.io/aquasecurity/trivy:0.76.2   images-scan (latest 2026-11-25; the
#                          Docker Hub image no longer exists — GHCR is the
#                          official registry and its tags carry no v- prefix)

SHELL := /bin/bash
.DEFAULT_GOAL := help

GO_IMG   ?= golang:1.27.3
NODE_IMG ?= node:26.15.1
# Playwright image tag MUST match @playwright/test in frontend/package.json
# (the bundled browsers are version-locked to the runner).
E2E_IMG  ?= mcr.microsoft.com/playwright:v1.66.1-noble
TF_IMG   ?= hashicorp/terraform:1.17.1 # pinned at step 1.1 (D-017; `latest` was v1.17.1 on 2026-11-03)
TOFU_IMG ?= ghcr.io/opentofu/opentofu:1.13.10 # OpenTofu CLI: resolves opentofu/* provider sources natively
COMPOSE  ?= docker compose
# --- registry + image tooling (D-033) ---
REGISTRY  ?= ghcr.io/tarfeef101
IMAGE_TAG ?= $(shell git rev-parse --short HEAD)
TRIVY_IMG ?= ghcr.io/aquasecurity/trivy:0.76.2
HELM_IMG ?= alpine:3.22
HELM_VERSION := 4.3.1
# sha256 of get.helm.sh/helm-v$(HELM_VERSION)-linux-amd64.tar.gz (re-verify when the pin bumps).
# Value must stay space-clean: a trailing space (e.g. from an inline # comment) breaks
# sha256sum -c's hash<sp><sp>filename parsing and yields a "  /tmp/h.tgz" filename error.
HELM_SHA256 := 0403a88ae20913d11b10a2467b50087721fea7581736da6b9d3992f5357fe54b
HELM_SETUP = apk add --no-cache --quiet curl >/dev/null; curl -fsSL https://get.helm.sh/helm-v$(HELM_VERSION)-linux-amd64.tar.gz -o /tmp/h.tgz && echo "$(HELM_SHA256)  /tmp/h.tgz" | sha256sum -c - && tar -xzf /tmp/h.tgz -C /tmp
ROOT     := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))

# Named cache volumes (Docker-managed storage — not host paths)
GO_BUILD_VOL  := ftrk-go-build
GO_MOD_VOL    := ftrk-go-modcache
NPM_CACHE_VOL := ftrk-npm-cache

DOCKER_GO = docker run --rm -v $(ROOT)/backend:/src -w /src -v $(GO_BUILD_VOL):/root/.cache/go-build -v $(GO_MOD_VOL):/go/pkg/mod $(GO_IMG)
# testcontainers tests spawn ephemeral containers via the host daemon (standard CI
# pattern). The mount is the repo root (not just backend/) with -w /src/backend:
# the repo-package tests read frontend sources they pin against (the
# category-defaults drift test, step 2.5a). NOTE: the extra mount must stay
# BEFORE the image name — appending it after $(DOCKER_GO) would make docker
# parse it as a command argument.
DOCKER_GO_TC = docker run --rm -v $(ROOT):/src -w /src/backend -v $(GO_BUILD_VOL):/root/.cache/go-build -v $(GO_MOD_VOL):/go/pkg/mod -v /var/run/docker.sock:/var/run/docker.sock $(GO_IMG)
DOCKER_NODE = docker run --rm -v $(ROOT)/frontend:/app -w /app -v $(NPM_CACHE_VOL):/root/.npm $(NODE_IMG)

.PHONY: help
help: ## List this Makefile's targets
	@grep -E '^[a-zA-Z0-9_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

# ---------- build ----------

.PHONY: build
build: backend-build frontend-build ## Build everything (backend + frontend)

.PHONY: backend-build
backend-build: ## Build Go module + cmd/api and cmd/worker (golang:1.27.3)
	$(DOCKER_GO) sh -c 'go build ./... && go build -o bin/api ./cmd/api && go build -o bin/worker ./cmd/worker'

.PHONY: frontend-build
frontend-build: ## Build frontend SPA bundle (node:26)
	$(DOCKER_NODE) sh -c 'npm ci && npm run build'

# ---------- test ----------

.PHONY: test
test: backend-test ## Run all tests

.PHONY: backend-test
backend-test: ## Backend unit + testcontainers integration tests (golang:1.27.3)
	$(DOCKER_GO_TC) sh -c 'go test ./...'

.PHONY: frontend-test-unit
frontend-test-unit: ## Run frontend vitest unit tests (node:26.15.1 container)
	$(DOCKER_NODE) sh -c 'npm ci && npx vitest run'

# Frontend e2e (Playwright, tests/e2e/): boots the compose SUBSET
# (postgres, migrate, backend, keycloak, frontend — no worker/mailpit/llm),
# applies migrations as a blocking `run` so the backend never races goose,
# and waits for readiness: vite dev server on :18082, the Keycloak realm's
# discovery endpoint, AND a successful test-user password grant (dev-init.sh
# re-syncs that password slightly after Keycloak reports ready, so probing
# the grant itself covers the race). The Playwright container runs with
# --network host, so the dev ports are reachable on localhost and the
# image's preinstalled browsers need no download. The subset is torn down
# in the same target; the named volumes (pg data, KC data) are KEPT so the
# idempotent seed makes re-runs fast. `down` is scoped to the five services
# so a concurrently running dev stack (worker, mailpit, …) is left alone.
# Host curl is used for the readiness probes only (no toolchain on host).
#
# The backend REQUIRES a real KEK (64 hex chars; the all-zeros placeholder
# from .env.example is rejected by config validation), so a worktree/CI
# checkout with no .env cannot boot the stack. The target therefore keeps
# its OWN random KEK in ./.env.e2e (gitignored): generated once with
# /dev/urandom, then reused on every run. Stability is REQUIRED, not just
# convenient — the kept pg volume holds per-user DEKs wrapped under that
# KEK, so rotating it mid-volume makes the backend 500 on every
# authenticated call (recovery: delete .env.e2e AND the ftrk-pg-data
# volume). Precedence: .env.e2e > the user's .env (honoured in checkouts
# whose dev volume already carries data under that KEK) > fresh random.
#
# The curl probes prove the servers are UP, not that the vite dev server's
# dep optimizer has finished: the frontend container runs `npm ci` on every
# boot (wiping the node_modules/.vite cache), and until the optimizer's scan
# completes the browser's VERSIONED module requests (/node_modules/.vite/
# deps/*.js?v=…) 504 — the bare file path 200s long before that, so no curl
# probe can see it. Playwright's global setup therefore loads the page in a
# real browser and waits for the signed-out prompt to render before the
# specs start (see tests/e2e/global-setup.ts).
#
# Two more cold-start traps, both found empirically:
# (1) the Playwright container must NOT run its own `npm ci`: /app is the
#     same host-mounted tree the dev server is optimizing, and a second
#     `npm ci` wipes node_modules out from under the running optimizer (and
#     fights it for the shared npm cache volume) — observed stalling the
#     cold scan past 160s so that no browser reload during the run ever
#     converged. The frontend container's boot `npm ci` already installed
#     every dep (incl. @playwright/test), so the image's node runs the
#     project's playwright straight from the shared node_modules. With the
#     race removed, the cold optimizer settles in ~9s — well before the
#     probes pass and the first spec runs.
# (2) a page whose first module load 504s has no vite WS client connected
#     yet, so the dev server's "optimized dependencies changed" full-reload
#     never reaches it — recovery requires an actual reload landing AFTER
#     the scan completes (the global setup's forced reloads cover that).
# The Makefile also gates on the optimizer's own artifact before launching
# the runner: node_modules/.vite/deps/_metadata.json (host-visible via the
# frontend mount) must exist with an mtime stable across two reads 10s
# apart — a mid-scan rewrite bumps it. Measured cold settle is ~10s, so
# this costs one extra 10s poll in the common case and turns the
# browser-side 120s wait from the primary gate into a second line of
# defense.
.PHONY: frontend-test-e2e
frontend-test-e2e: ## Run frontend Playwright e2e tests (compose subset + playwright container)
	if [ -f .env.e2e ]; then \
	  KEK=$$(sed -n 's/^KEK=//p' .env.e2e | head -n1); \
	elif [ -f .env ] && grep -q '^KEK=' .env; then \
	  KEK=$$(sed -n 's/^KEK=//p' .env | head -n1); \
	  echo "KEK=$$KEK" > .env.e2e; \
	else \
	  KEK=$$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n'); \
	  echo "KEK=$$KEK" > .env.e2e; \
	fi; \
	export KEK; \
	$(COMPOSE) -f docker-compose.dev.yml up -d postgres keycloak; \
	$(COMPOSE) -f docker-compose.dev.yml run --rm migrate up; \
	$(COMPOSE) -f docker-compose.dev.yml up -d backend frontend; \
	ok=0; \
	for i in $$(seq 1 120); do \
	  if curl -sf http://localhost:18082/ >/dev/null \
	     && curl -sf http://localhost:18081/realms/finance/.well-known/openid-configuration >/dev/null \
	     && curl -sf -o /dev/null -X POST http://localhost:18081/realms/finance/protocol/openid-connect/token \
	          -d "grant_type=password&client_id=finance-spa&username=test&password=$${FTRK_TEST_USER_PASSWORD:-test1234}"; then \
	    ok=1; break; \
	  fi; \
	  sleep 3; \
	done; \
	if [ "$$ok" != "1" ]; then \
	  echo "e2e stack did not become ready (frontend :18082, Keycloak realm discovery + test-user password grant :18081)" >&2; \
	  $(COMPOSE) -f docker-compose.dev.yml logs --tail=50 postgres migrate backend keycloak frontend >&2; \
	  $(COMPOSE) -f docker-compose.dev.yml down postgres migrate backend keycloak frontend; \
	  exit 1; \
	fi; \
	_meta="$(ROOT)/frontend/node_modules/.vite/deps/_metadata.json"; \
	_settled=0; _last=""; \
	for _i in $$(seq 1 24); do \
	  if [ -f "$$_meta" ]; then \
	    _cur=$$(stat -c %Y "$$_meta"); \
	    if [ -n "$$_last" ] && [ "$$_cur" = "$$_last" ]; then _settled=1; break; fi; \
	    _last="$$_cur"; \
	  else \
	    _last=""; \
	  fi; \
	  sleep 10; \
	done; \
	if [ "$$_settled" != "1" ]; then \
	  echo "vite dep optimizer did not settle (frontend/node_modules/.vite/deps/_metadata.json mtime unstable for 240s)" >&2; \
	  $(COMPOSE) -f docker-compose.dev.yml logs --tail=50 frontend >&2; \
	  $(COMPOSE) -f docker-compose.dev.yml down postgres migrate backend keycloak frontend; \
	  exit 1; \
	fi; \
	docker run --rm --network host \
	  -v $(ROOT)/frontend:/app -w /app \
	  -e FTRK_TEST_USER_PASSWORD=$${FTRK_TEST_USER_PASSWORD:-test1234} \
	  $(E2E_IMG) npx playwright test; \
	rc=$$?; \
	$(COMPOSE) -f docker-compose.dev.yml down postgres migrate backend keycloak frontend; \
	exit $$rc

# ---------- lint / fmt ----------

.PHONY: lint
lint: backend-lint frontend-lint ## Lint everything

.PHONY: backend-lint
backend-lint: ## go vet + gofmt check (golang:1.27.3)
	$(DOCKER_GO) sh -c 'set -e; go vet ./...; bad=$$(gofmt -l .); [ -z "$$bad" ] || { echo "gofmt needed on:"; echo "$$bad"; exit 1; }'

.PHONY: frontend-lint
frontend-lint: ## svelte-check + eslint (node:26)
	$(DOCKER_NODE) sh -c 'npm ci && npm run check && npm run lint'

.PHONY: fmt
fmt: backend-fmt frontend-fmt ## Format everything

.PHONY: backend-fmt
backend-fmt: ## gofmt -w (golang:1.27.3)
	$(DOCKER_GO) sh -c 'gofmt -w .'

.PHONY: frontend-fmt
frontend-fmt: ## prettier --write (node:26)
	$(DOCKER_NODE) sh -c 'npm ci && npm run format'

# ---------- migrations ----------

.PHONY: migrate
migrate: ## Apply DB migrations (goose up) via the compose migrate service
	$(COMPOSE) -f docker-compose.dev.yml run --rm migrate up

.PHONY: migrate-down
migrate-down: ## Roll back DB migrations (goose down)
	$(COMPOSE) -f docker-compose.dev.yml run --rm migrate down

.PHONY: migrate-status
migrate-status: ## Show migration status (goose status)
	$(COMPOSE) -f docker-compose.dev.yml run --rm migrate status

# ---------- secrets ----------

.PHONY: gen-kek
gen-kek: ## Print a random 64-hex-char (32 B) KEK for .env (D-020; host coreutils only — a dev-credential helper, not a toolchain)
	@head -c 32 /dev/urandom | od -An -v -tx1 | tr -d " \n"; echo

# ---------- dev stack ----------

.PHONY: dev
dev: ## Boot full local stack (postgres, backend, frontend, Keycloak, Mailpit)
	$(COMPOSE) -f docker-compose.dev.yml up --build -d; \
	$(COMPOSE) -f docker-compose.dev.yml ps

.PHONY: dev-ps
dev-ps: ## Show local stack status
	$(COMPOSE) -f docker-compose.dev.yml ps

.PHONY: dev-logs
dev-logs: ## Tail local stack logs
	$(COMPOSE) -f docker-compose.dev.yml logs -f --tail=100

.PHONY: dev-down
dev-down: ## Stop the local stack
	$(COMPOSE) -f docker-compose.dev.yml down

.PHONY: dev-llm
dev-llm: ## Boot opt-in LLM services (llama-init + llama; first boot downloads ~2.5 GB model)
	$(COMPOSE) -f docker-compose.dev.yml --profile llm up -d llama-init llama; \
	$(COMPOSE) -f docker-compose.dev.yml ps

.PHONY: dev-llm-down
dev-llm-down: ## Stop the opt-in LLM services (model volume persists)
	$(COMPOSE) -f docker-compose.dev.yml --profile llm down llama llama-init

.PHONY: dev-llm-clean
dev-llm-clean: ## Remove the downloaded LLM model volume (ftrk-llm-model); next dev-llm re-downloads
	$(COMPOSE) -f docker-compose.dev.yml volume rm ftrk-llm-model

# ---------- images (D-033: ghcr.io/tarfeef101/stonks-*) ----------
# The frontend image takes NO build args: the SPA fetches its config from
# GET /api/v1/public-config at runtime, and the CSP template (with markers)
# is rendered from deploy-time env at container start — see frontend/Dockerfile.

.PHONY: images
images: ## Build production container images locally (no push), tagged :$(IMAGE_TAG)
	docker build -t $(REGISTRY)/stonks-backend:$(IMAGE_TAG) backend/ && \
	docker build -t $(REGISTRY)/stonks-frontend:$(IMAGE_TAG) frontend/

.PHONY: images-push
images-push: ## Build + push both images to $(REGISTRY) — OPERATOR-GATED (gh token needs write:packages)
	docker buildx build --platform linux/amd64 -t $(REGISTRY)/stonks-backend:$(IMAGE_TAG) --push backend/ && \
	docker buildx build --platform linux/amd64 -t $(REGISTRY)/stonks-frontend:$(IMAGE_TAG) --push frontend/

.PHONY: images-scan
images-scan: ## Trivy scan of both local images after `make images` (HIGH,CRITICAL, exit 1; first run downloads the vuln DB)
	docker run --rm -v /var/run/docker.sock:/var/run/docker.sock $(TRIVY_IMG) image --severity HIGH,CRITICAL --exit-code 1 $(REGISTRY)/stonks-backend:$(IMAGE_TAG) && \
	docker run --rm -v /var/run/docker.sock:/var/run/docker.sock $(TRIVY_IMG) image --severity HIGH,CRITICAL --exit-code 1 $(REGISTRY)/stonks-frontend:$(IMAGE_TAG)

# ---------- helm 4.3.1 (no official image: alpine + sha256-verified tarball) ----------
# The chart (deploy/chart/stonks, plan §10.2) does not exist yet — helm-lint,
# helm-template and chart-push become runnable when it lands; helm-version
# smoke-tests the fetch+verify recipe. No helm target needs a cluster.

.PHONY: helm-version
helm-version: ## Smoke-test the pinned helm (expect v4.3.1)
	docker run --rm $(HELM_IMG) sh -c '$(HELM_SETUP) && /tmp/linux-amd64/helm version --short'

.PHONY: helm-lint
helm-lint: ## Lint deploy/chart/stonks (no cluster needed; non-secret example values satisfy the required-value render checks)
	docker run --rm -v $(ROOT):/w -w /w $(HELM_IMG) sh -c '$(HELM_SETUP) && /tmp/linux-amd64/helm lint deploy/chart/stonks -f deploy/chart/stonks/values.example.yaml'

.PHONY: helm-template
helm-template: ## Render deploy/chart/stonks to stdout (no cluster needed; non-secret example values satisfy the required-value render checks)
	docker run --rm -v $(ROOT):/w -w /w $(HELM_IMG) sh -c '$(HELM_SETUP) && /tmp/linux-amd64/helm template stonks deploy/chart/stonks -f deploy/chart/stonks/values.example.yaml'

.PHONY: chart-push
chart-push: ## Package the chart and push to oci://$(REGISTRY)/stonks-chart — OPERATOR-GATED
	docker run --rm -v $(ROOT):/w -w /w -v $(HOME)/.docker:/root/.docker:ro $(HELM_IMG) sh -c '$(HELM_SETUP) && /tmp/linux-amd64/helm package deploy/chart/stonks -d /tmp/charts && /tmp/linux-amd64/helm push /tmp/charts/stonks-chart-*.tgz oci://$(REGISTRY)/'

# ---------- terraform (templates only — never applied) ----------
# `tf-validate` runs `init` per directory; the resulting .terraform.lock.hcl
# files are generated byproducts (exact provider versions are already pinned
# in the configs) and are removed afterwards so the working tree stays clean.
#
# Image selection is per directory: the hashicorp CLI resolves two-part
# provider sources (e.g. `opentofu/helm`) against registry.terraform.io,
# which does not host the `opentofu/*` namespace, so directories referencing
# opentofu/* sources are validated with the OpenTofu CLI instead (it resolves
# them natively against registry.opentofu.org, which also mirrors
# `auth0/auth0`). D-038.

TF_DIRS := $(shell find infra -name '*.tf' -not -path '*/.terraform/*' 2>/dev/null | xargs -r -n1 dirname 2>/dev/null | sort -u)

.PHONY: tf-validate
tf-validate: ## Validate Terraform templates (init -backend=false, validate, fmt -check per module)
	@if [ -n "$(TF_DIRS)" ]; then \
	  for d in $(TF_DIRS); do \
	    if grep -lq 'opentofu/' $$d/*.tf 2>/dev/null; then img=$(TOFU_IMG); else img=$(TF_IMG); fi; \
	    echo "== $$d [$${img##*/}]"; \
	    docker run --rm -v $(ROOT):/w -w /w/$$d $$img init -backend=false -input=false && \
	    docker run --rm -v $(ROOT):/w -w /w/$$d $$img validate && \
	    docker run --rm -v $(ROOT):/w -w /w/$$d $$img fmt -check && \
	    rm -f $$d/.terraform.lock.hcl; \
	  done; \
	fi
