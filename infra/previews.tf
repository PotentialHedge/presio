# Where pull requests are tried out (.github/workflows/preview.yml): a Worker of
# their own, which is only ever deployed to as Previews, with a database and a
# bucket they share. Nothing here can reach the real ones.
resource "cloudflare_worker" "preview" {
  account_id = var.account_id
  name       = "${var.worker_name}-preview"

  # On <preview>-<worker>.<account>.workers.dev, which isn't indexed.
  subdomain = {
    enabled          = false
    previews_enabled = true
  }

  observability = {
    enabled = true
  }
}

resource "cloudflare_d1_database" "preview" {
  account_id       = var.account_id
  name             = "${var.worker_name}-preview"
  jurisdiction     = "eu"
  read_replication = { mode = "disabled" }
}

resource "cloudflare_r2_bucket" "preview" {
  account_id   = var.account_id
  name         = "${var.worker_name}-preview-files"
  jurisdiction = "eu"
}

# Previews have no Cron Triggers, so the hourly cleanup never runs for them.
resource "cloudflare_r2_bucket_lifecycle" "preview" {
  account_id   = var.account_id
  bucket_name  = cloudflare_r2_bucket.preview.name
  jurisdiction = "eu"
  rules = [{
    id         = "Delete after a week"
    enabled    = true
    conditions = { prefix = "" }
    delete_objects_transition = {
      condition = { type = "Age", max_age = 7 * 24 * 60 * 60 }
    }
  }]
}
