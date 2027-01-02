# ---------------------------------------------------------------------------
# Auth0 — tenant created out-of-band in the dashboard (app repo runbook:
# docs/AUTH0-SETUP.md). The Management API token that pins the tenant
# lives in the root module: it configures the root's auth0 provider,
# which is passed into this module via `providers = {}`.
# ---------------------------------------------------------------------------

variable "app_origin" {
  description = "Origin of the deployed web app: scheme + host + port if non-default, no trailing slash (e.g. \"https://stonks.tareef.tech:16443\"). Used as the SPA callback, CORS origin, and post-logout redirect URL."
  type        = string
}

variable "auth0_client_name" {
  description = "Display name of the Auth0 SPA client application."
  type        = string
  default     = "finance-spa"
}

variable "auth0_api_name" {
  description = "Display name of the Auth0 resource server the SPA authenticates against."
  type        = string
  default     = "finance-api"
}

variable "oidc_audience" {
  description = "OIDC audience the backend verifies at boot. Single source of truth: it sets both the Auth0 resource server identifier and the chart's `oidc.audience`, so the two can never drift."
  type        = string
  default     = "finance-api"
}

# ---------------------------------------------------------------------------
# Kubernetes / Helm
# ---------------------------------------------------------------------------

variable "namespace" {
  description = "Release namespace."
  type        = string
  default     = "stonks"
}

variable "release_name" {
  description = "Helm release name. The chart names its objects <release>-* and the module expects its Secret at <release>-secrets."
  type        = string
  default     = "stonks"
}

variable "chart_version" {
  description = "Chart version pin (re-pin at each deploy; the digest of 0.1.3 is recorded in the app repo's docs/OPERATOR.md §2.1)."
  type        = string
  default     = "0.1.3"
}

variable "image_tag" {
  description = "Git short SHA the backend/frontend images were built + pushed from. The chart's `latest` defaults are sentinels that never exist in the registry."
  type        = string
}

variable "postgres_image_tag" {
  description = "Postgres image minor pin (re-verify when `postgres:18` moves; keep the backup CronJob in sync — app repo docs/OPERATOR.md §2.1/§4.1)."
  type        = string
  default     = "18.7"
}

variable "values_file" {
  description = "Path to the chart values file (static, non-secret config: newrelic/smtp/llm settings + the postgres user/db the module bakes into DATABASE_URL). Empty (default) = the module's own values.yaml; point it at your own file for per-environment config."
  type        = string
  default     = ""
}

# ---------------------------------------------------------------------------
# Secrets — the chart 0.1.3 contract: these land in the k8s Secret
# (local.optional_secret_entries in kubernetes.tf). Sensitive variables
# are never committed (TF_VAR_* or a git-ignored -var-file).
# ---------------------------------------------------------------------------

variable "kek" {
  description = "64-hex key-encryption key (generate with `make gen-kek` in the app repo)."
  type        = string
  sensitive   = true
}

variable "postgres_password" {
  description = "Postgres password for the in-cluster database (no special characters — it is interpolated unescaped into DATABASE_URL)."
  type        = string
  sensitive   = true
}

variable "oidc_client_secret" {
  description = "Empty (default) for the first-party PKCE SPA — no client secret exists at runtime."
  type        = string
  default     = ""
  sensitive   = true
}

variable "nr_license_key" {
  description = "New Relic license key. Empty (default) = no telemetry (opt-in, off by default)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "smtp_pass" {
  description = "SMTP password. Empty = mail off (the non-secret smtp.* settings are in the values file)."
  type        = string
  default     = ""
  sensitive   = true
}

variable "llm_api_key" {
  description = "LLM API key. Empty = LLM off (the non-secret llm.* settings are in the values file)."
  type        = string
  default     = ""
  sensitive   = true
}

# ---------------------------------------------------------------------------
# Optional daily Postgres backup CronJob (the parameterized form of the
# app repo's deploy/ops/pg-backup-cronjob.yaml — D-037: operator-owned
# ops surface).
# ---------------------------------------------------------------------------

variable "pg_backup_enabled" {
  description = "Set true to manage the backup CronJob + PVC with Terraform. Otherwise `kubectl apply -f` the app repo's deploy/ops/pg-backup-cronjob.yaml (and ignore pg_backup.tf)."
  type        = bool
  default     = false
}

variable "pg_backup_storage_class" {
  description = "Storage class for the backup PVC (default matches the chart's default storage class)."
  type        = string
  default     = "longhorn"
}
