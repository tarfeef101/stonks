# stonks — child module: Auth0 tenant settings + SPA client + API, k8s
# release namespace + app Secret + Helm release, and an optional daily
# Postgres backup CronJob.
#
# Provider policy: NO pins — floors only, so your root stays in control of
# the exact versions. This module declares NO provider blocks of its own:
# the root configures all three providers (auth0, kubernetes, helm) and
# passes its default instances down via the `providers` meta-argument
# (see README).
#
# The `source` lines below are NOT optional and MUST equal the source
# your root declares for each provider. Verified empirically (2026-11-26):
# a source-less child requirement resolves to hashicorp/<name>, which
# mismatches the instance the root passes ("Provider type mismatch" for
# opentofu/* and auth0/auth0). If your root's sources differ, change them
# here (three lines). Version constraints merge with your root's: e.g.
# root `~> 2.38.0` + child `>= 2.7.0` → 2.38.x.
#
# Floors are the lowest releases that contain everything this module uses,
# verified against provider changelogs and 2.38.0/2.17.0/1.7.0 schema dumps
# (2026-11-26):
#   kubernetes >= 2.7.0  — versioned resource names (*_v1) introduced in
#                          2.7.0; `kubernetes_manifest` GA since 2.6.0
#   helm       >= 2.5.0  — OCI chart support (oci://...)
#   auth0      >= 1.7.0  — `require_proof_of_possession` on auth0_client;
#                          `domain` computed on the auth0_tenant data source

terraform {
  # OpenTofu-compatible floor (provider inheritance, modern HCL).
  required_version = ">= 1.5.0"

  required_providers {
    auth0 = {
      source  = "auth0/auth0"
      version = ">= 1.7.0"
    }
    kubernetes = {
      source  = "opentofu/kubernetes"
      version = ">= 2.7.0"
    }
    helm = {
      source = "opentofu/helm"
      # Ceiling: in helm 3.x the `set`/`set_sensitive` blocks and the
      # provider's `kubernetes` block became attributes — 3.x breaks the
      # HCL in this module.
      version = ">= 2.5.0, < 3.0.0"
    }
  }

  # No backend configured on purpose: use whatever state backend your
  # root module uses. NEVER commit *.tfstate* files, tokens, or the
  # .terraform/ directory.
}
