# Optional: daily Postgres backup CronJob + PVC — the parameterized form of
# the app repo's deploy/ops/pg-backup-cronjob.yaml (D-037: ops topology
# stays operator-owned). Disabled by default; enable with
# pg_backup_enabled = true, or `kubectl apply -f` the app repo manifest
# (and drop this file).
#
# The manifests live in plain YAML files (pg-backup-pvc.yaml,
# pg-backup-cronjob.yaml) rendered with templatefile — no inline YAML
# blocks. The PVC lives on the cluster — it does NOT survive total cluster
# loss. If you want an off-cluster copy, add your own transport (the dumps
# are portable plain-SQL gzips, e.g. an `s3 cp` step after each run).

resource "kubernetes_manifest" "backups_pvc" {
  count = var.pg_backup_enabled ? 1 : 0

  # PVC binding is async (provisioner) — don't block the apply. The
  # `wait { }` block is opt-in in the kubernetes provider; omitting it
  # keeps the apply non-blocking.
  manifest = templatefile("${path.module}/pg-backup-pvc.yaml", {
    release_name  = var.release_name
    namespace     = var.namespace
    storage_class = var.pg_backup_storage_class
  })
}

resource "kubernetes_manifest" "pg_backup" {
  count = var.pg_backup_enabled ? 1 : 0

  depends_on = [kubernetes_manifest.backups_pvc]

  manifest = templatefile("${path.module}/pg-backup-cronjob.yaml", {
    release_name = var.release_name
    namespace    = var.namespace
    image_tag    = var.postgres_image_tag
    # The release Secret (the chart consumes it as secrets.existingSecret).
    secret_name = kubernetes_secret_v1.app.metadata[0].name
    # From the values file (see local.postgres_user/pg_db in kubernetes.tf).
    pg_user = local.postgres_user
    pg_db   = local.postgres_db
    # The chart names its Postgres Service <release>-postgres.
    pg_host = "${var.release_name}-postgres"
  })
}
