# Kubernetes — release namespace, the app Secret, and the Helm release.
#
# The chart (oci://ghcr.io/tarfeef101/stonks-chart, 0.1.3+) creates
# everything else in the release namespace. Its `ingress` values reference
# pre-existing, operator-owned gateway-api objects (app repo D-034) — the
# module sets nothing outside the release namespace.
#
# Config split (chart 0.1.3 contract): the Secret carries ONLY genuinely
# secret values; everything non-secret goes to the chart as values:
#   - static config: the file at `values_file` (the module ships a default
#     values.yaml), passed verbatim as the release's `values`;
#   - computed values: the `set` blocks on the release — anything derived
#     from module inputs or the Auth0 resources. A values file must not
#     define the keys the `set` blocks own (helm applies `set` last).

locals {
  # Static, non-secret chart values — the file verbatim (module default:
  # values.yaml next to this file; `values_file` points at the consumer's
  # override). Empty (default) = the module's own file; the conditional
  # lives here because variable defaults may not reference path.module.
  values_content = file(var.values_file != "" ? var.values_file : "${path.module}/values.yaml")

  # Decoded view of the values file — the module reads postgres.user/db
  # from it to build DATABASE_URL (the chart requires them anyway).
  values = yamldecode(local.values_content)

  postgres_user = lookup(lookup(local.values, "postgres", {}), "user", "")
  postgres_db   = lookup(lookup(local.values, "postgres", {}), "db", "")

  # In-cluster Postgres DSN (the chart's default topology; the postgres
  # Service is named <release>-postgres). It embeds the DB password —
  # that is why DATABASE_URL lives in the Secret.
  database_url = "postgres://${local.postgres_user}:${var.postgres_password}@${var.release_name}-postgres:5432/${local.postgres_db}"

  oidc_issuer = "https://${data.auth0_tenant.this.domain}"

  # Optional secret keys — included in the Secret only when non-empty
  # (the chart renders their refs `optional: true`; absent = feature off).
  optional_secret_entries = merge(
    var.oidc_client_secret != "" ? { OIDC_CLIENT_SECRET = var.oidc_client_secret } : {},
    var.nr_license_key != "" ? { NR_LICENSE_KEY = var.nr_license_key } : {},
    var.smtp_pass != "" ? { SMTP_PASS = var.smtp_pass } : {},
    var.llm_api_key != "" ? { LLM_API_KEY = var.llm_api_key } : {},
  )
}

resource "kubernetes_namespace_v1" "this" {
  metadata {
    name = var.namespace
  }
}

# The chart requires this Secret to pre-exist (it is never created by the
# chart). Key contract: app repo deploy/chart/stonks/README.md — only
# genuinely secret values (3 required + up to 4 optional).
resource "kubernetes_secret_v1" "app" {
  metadata {
    name      = "${var.release_name}-secrets"
    namespace = kubernetes_namespace_v1.this.metadata[0].name
  }

  data = merge(
    {
      # Required by the backend / chart (their refs have no `optional:`).
      KEK               = var.kek
      DATABASE_URL      = local.database_url
      POSTGRES_PASSWORD = var.postgres_password
    },
    local.optional_secret_entries,
  )

  lifecycle {
    # precondition (an assumption on the values file, not a guarantee
    # about the Secret): fails before the Secret is applied and before
    # helm_release runs (it depends_on this Secret).
    precondition {
      condition     = local.postgres_user != "" && local.postgres_db != ""
      error_message = "values_file must define postgres.user and postgres.db — the module builds DATABASE_URL from them (and the chart requires both)."
    }
  }
}

resource "helm_release" "this" {
  name             = var.release_name
  chart            = "oci://ghcr.io/tarfeef101/stonks-chart"
  version          = var.chart_version
  create_namespace = true
  namespace        = var.namespace
  depends_on       = [kubernetes_secret_v1.app]

  values = [local.values_content]

  # Computed values — Auth0 outputs, module inputs, or derived from them.
  # These 7 keys are owned by the module. (Helm provider 2.x: `set` is a
  # block, not a list attribute.)
  set {
    name  = "secrets.existingSecret"
    value = "${var.release_name}-secrets"
  }
  set {
    name  = "oidc.issuer"
    value = local.oidc_issuer
  }
  set {
    name  = "oidc.clientId"
    value = auth0_client.spa.client_id
  }
  set {
    name  = "oidc.audience"
    value = var.oidc_audience
  }
  # SENTINEL OVERRIDE — both image tags MUST be the git short SHA the
  # images were built + pushed from (the chart's `latest` defaults never
  # exist in the registry).
  set {
    name  = "images.backend.tag"
    value = var.image_tag
  }
  set {
    name  = "images.frontend.tag"
    value = var.image_tag
  }
  set {
    name  = "postgres.image.tag"
    value = var.postgres_image_tag
  }
}
