# stonks — child module

Terraform child module that provisions everything the Personal Finance
Tracker app needs to run: the Auth0 tenant settings + SPA client + API
resource, and the Kubernetes release namespace, app Secret, and Helm
release (chart `oci://ghcr.io/tarfeef101/stonks-chart`), plus an optional
daily Postgres backup CronJob.

It contains **no secret values** — every sensitive input is a variable
with no committed default (pass via `TF_VAR_*` env vars or a git-ignored
`-var-file` at apply time).

## Using it as a child module

This module declares **no provider blocks of its own** — its providers are
configured by your root and passed down with the `providers`
meta-argument, as with any normal child module. In your root:

```hcl
terraform {
  required_providers {
    kubernetes = { source = "opentofu/kubernetes", version = "~> 2.38.0" }
    helm       = { source = "opentofu/helm",       version = "~> 2.17.0" }
    auth0      = { source = "auth0/auth0",         version = ">= 1.7.0" }
  }
}

provider "auth0" {
  api_token = var.auth0_api_token   # root-level variable (sensitive)
}

provider "kubernetes" {
  # empty = standard discovery (in-cluster first, then KUBECONFIG /
  # ~/.kube/config)
  config_path = var.kubeconfig_path != "" ? var.kubeconfig_path : null
}

provider "helm" {
  kubernetes {   # helm 2.x: a block (3.x made it an attribute)
    config_path = var.kubeconfig_path != "" ? var.kubeconfig_path : null
  }
}

module "stonks" {
  source = "github.com/<you>/stonks//infra/terraform/modules/stonks"
  # (or a local path / registry source)

  providers = {
    auth0      = auth0
    kubernetes = kubernetes
    helm       = helm
  }

  app_origin        = "https://<your-app-origin>"
  image_tag         = var.deploy_sha
  kek               = var.app_kek
  postgres_password = var.app_pg_password

  # everything else has a default (see variables.tf)
}
```

The module declares **no provider pins — floors only**, so your root stays
in control of the exact versions. The provider `source`s in `versions.tf`
must match the ones your root declares — and this is not optional
(verified empirically: a source-less child requirement resolves to
`hashicorp/<name>`, which mismatches the instance the root passes).
Constraints merge with your root's: root `~> 2.38.0` + child
`>= 2.7.0` → 2.38.x.

| Provider | Floor (child) | Why that floor (verified 2026-11-26) |
|---|---|---|
| `auth0` | `>= 1.7.0` | `require_proof_of_possession` on `auth0_client` since 1.7.0; `domain` computed on the `auth0_tenant` data source since 1.7.0 |
| `kubernetes` | `>= 2.7.0` | versioned resource names (`*_v1`) introduced in 2.7.0; `kubernetes_manifest` GA since 2.6.0 |
| `helm` | `>= 2.5.0, < 3.0.0` | OCI chart support since 2.5.0; the `< 3.0.0` ceiling is load-bearing — in helm 3.x the `set`/`set_sensitive` blocks and the provider's `kubernetes` block became attributes, which breaks the HCL in this module |

`required_version = ">= 1.5.0"` (OpenTofu-compatible). No backend is
configured — your root module's state backend applies. Never commit state.

## Files

| File | What it manages |
|---|---|
| `versions.tf` | Version floors only — no pins. The three `source`s must match your root's (see note above). No provider blocks — your root configures the providers and passes them via `providers = {}` (see usage above). |
| `auth0.tf` | `auth0_tenant` settings on the token-pinned tenant (`friendly_name`), the SPA client (OIDC-conformant, PKCE) + API resource server (RS256, identifier = `oidc_audience`) + `email`/`profile` scopes, and a `data "auth0_tenant"` read for the tenant `domain` (the resource does not expose it). Client/API display names are variables with defaults (`auth0_client_name`, `auth0_api_name`). |
| `kubernetes.tf` | Release namespace, the app Secret (genuinely-secret values only), the `file()` read of the values file, and the `helm_release` (static config from the values file + computed `set` blocks). |
| `values.yaml` | The default chart values file: static, non-secret config only (`newrelic.applicationId`, `smtp.*`, `llm.*`, `postgres.{user,db}`). Override via the `values_file` variable. |
| `pg_backup.tf` + `pg-backup-pvc.yaml` + `pg-backup-cronjob.yaml` | Optional daily Postgres backup CronJob + PVC (parameterized form of the app repo's `deploy/ops/pg-backup-cronjob.yaml`; the YAML files are rendered with `templatefile`). Off by default. |
| `outputs.tf` | Issuer, client ID, tenant domain, secret name, release. |

## Config split: Secret vs. values file vs. `set` blocks

The chart 0.1.3 contract: the app Secret (named `<release>-secrets`)
carries **only genuinely secret values**: `KEK`, `DATABASE_URL` (derived
in a local from the values file's `postgres.{user,db}`, the password, and
the in-cluster Postgres host — it embeds the password), `POSTGRES_PASSWORD`,
plus up to four optional keys, present only when the corresponding variable
is non-empty: `OIDC_CLIENT_SECRET`, `NR_LICENSE_KEY`, `SMTP_PASS`,
`LLM_API_KEY`.

Everything else is non-secret and reaches the chart as Helm values, in two
streams:

- **Static config** — the file at `values_file` (default: the module's own
  `values.yaml`), passed verbatim as the release's `values`. Point
  `values_file` at your own file for per-environment config (different
  SMTP/LLM endpoints, New Relic app ID, postgres user/db, …).
- **Computed values** — the `set` blocks on the release: anything derived
  from module inputs or the Auth0 resources. The 7 keys:
  `secrets.existingSecret`, `oidc.issuer`, `oidc.clientId`,
  `oidc.audience`, `images.backend.tag`, `images.frontend.tag`,
  `postgres.image.tag`. A values file must not define these keys (helm
  applies `set` last — but don't rely on that).

The module deliberately does NOT choose where your secrets live (SSM,
Vault, …). It receives them as variables and writes the k8s Secret; wire
the values however you like (Terraform variables, a secrets pipeline,
`TF_VAR_*` at apply time).

## Prerequisites (out-of-band, not managed here)

- **Auth0 tenant** — one-time free signup in the dashboard (accounts cannot
  be created via the Management API). Then a Management API token with
  `full` scopes (app repo `docs/AUTH0-SETUP.md`). The token pins the
  tenant — no tenant variable exists on purpose. Everything the provider
  can manage on the tenant (settings, clients, API, scopes) is managed
  here, so a basically blank new tenant is enough.
- **Cluster**: a Kubernetes cluster your `kubernetes`/`helm` providers can
  reach. The chart's `ingress` values reference pre-existing gateway-api
  objects (see the chart's `values.yaml`/README) — create them, or point
  `values_file` at a file that overrides them.
- **Artifacts**: images + chart pushed to the OCI registry the release
  references (app repo: `make images-push && make chart-push`).
- **Credentials (root level, not module variables)**: the Auth0 token on
  the root's `auth0` provider; kubeconfig via standard discovery (or
  `config_path` on the root's `kubernetes`/`helm` providers).

## Apply

```sh
export TF_VAR_auth0_api_token='...'      # root-level, sensitive
terraform plan
terraform apply -var app_origin=https://<your-app-origin> \
  -var image_tag=<git-short-sha> \
  -var kek=<64-hex> -var postgres_password='...'
```

Every secret is a **sensitive variable with no committed default** — pass
them via `TF_VAR_*` env vars or a git-ignored `-var-file`. Required module
variables, no default: `app_origin`, `image_tag`, `kek`,
`postgres_password`. Provider credentials (`auth0_api_token`, kubeconfig)
are configured on the root's provider blocks, not here. Optional features
(NR, SMTP, LLM) default to empty = feature off: their non-secret parts are
in the values file (empty values render fine — the app treats a
missing/empty env var as "feature disabled"), and their secret parts only
appear in the Secret when set.

`values_file` must define `postgres.user` and `postgres.db` (the module
builds `DATABASE_URL` from them, and the chart requires both) — enforced
by a precondition on the Secret.

After apply, follow the first-install verification battery in the app
repo's `docs/OPERATOR.md` §2.3.

## Updating the deployment

1. Push new images + chart from a new git SHA (app repo Makefile targets).
2. Re-apply with `-var image_tag=<new-sha>` (and bump `chart_version` /
   `postgres_image_tag` if they moved).
3. `helm_release` re-runs; the chart's post-upgrade `goose` migration Job
   handles schema changes, and the backend `/readyz` keeps traffic off
   until the schema is current.

## What this does NOT manage

- The Auth0 tenant/account itself (one-time dashboard signup) — but all of
  its provider-manageable settings, clients, and APIs are managed here.
- Provider configuration itself — that's your root's job (see above).
- DNS, TLS edge, and the gateway-api objects the chart's ingress values
  reference — operator items.
- Where secret values are stored or how they reach the module — by design
  (see "Config split" above).
- Off-cluster backup transport (the backup PVC lives on the cluster) and
  the KEK rotation runbook (app repo `docs/OPERATOR.md` — ad-hoc, by
  design, D-037).
