output "oidc_issuer" {
  description = "OIDC issuer (https://<tenant domain>) — passed to the chart as `oidc.issuer`."
  value       = local.oidc_issuer
}

output "oidc_client_id" {
  description = "Client ID of the SPA client application (public value) — passed to the chart as `oidc.clientId`."
  value       = auth0_client.spa.client_id
}

output "tenant_domain" {
  description = "Auth0 tenant domain (informational)."
  value       = data.auth0_tenant.this.domain
}

output "secret_name" {
  description = "k8s Secret the chart consumes (in the release namespace)."
  value       = kubernetes_secret_v1.app.metadata[0].name
}

output "helm_release" {
  description = "Installed Helm release (name + chart version)."
  value       = "${helm_release.this.name} @ chart ${helm_release.this.version}"
}

output "database_url" {
  description = "In-cluster Postgres DSN — embeds the database password; handle like a secret."
  value       = local.database_url
  sensitive   = true
}
