# The Worker's shell. Its code, static files and settings are deployed by
# Wrangler (worker/), which leaves these alone; keep the two in step.
resource "cloudflare_worker" "app" {
  account_id = var.account_id
  name       = var.worker_name

  # Reached by its own host names only.
  subdomain = {
    enabled          = false
    previews_enabled = false
  }

  observability = {
    enabled = true
  }
}

# Both are bound in worker/wrangler.jsonc: the database by the id `tofu.sh
# production output` prints, the bucket by its name. The schema is Wrangler's
# (server/migrations/).
resource "cloudflare_d1_database" "app" {
  account_id   = var.account_id
  name         = var.worker_name
  jurisdiction = "eu"

  # Left out, every plan shows a change.
  read_replication = { mode = "disabled" }

  lifecycle { prevent_destroy = true }
}

resource "cloudflare_r2_bucket" "files" {
  account_id   = var.account_id
  name         = "${var.worker_name}-files"
  jurisdiction = "eu"

  lifecycle { prevent_destroy = true }
}

# The daily copies of accounts (worker/src/backup.ts).
resource "cloudflare_r2_bucket" "backups" {
  account_id   = var.account_id
  name         = "${var.worker_name}-backups"
  jurisdiction = "eu"

  lifecycle { prevent_destroy = true }
}

# Nothing can delete or change a copy for a month, the Worker included.
resource "cloudflare_r2_bucket_lock" "backups" {
  account_id   = var.account_id
  bucket_name  = cloudflare_r2_bucket.backups.name
  jurisdiction = "eu"
  rules = [{
    id        = "Keep for a month"
    enabled   = true
    prefix    = ""
    condition = { type = "Age", max_age_seconds = 30 * 24 * 60 * 60 }
  }]
}

# They hold people's addresses, so not for longer than useful either.
resource "cloudflare_r2_bucket_lifecycle" "backups" {
  account_id   = var.account_id
  bucket_name  = cloudflare_r2_bucket.backups.name
  jurisdiction = "eu"
  rules = [{
    id         = "Delete after three months"
    enabled    = true
    conditions = { prefix = "" }
    delete_objects_transition = {
      condition = { type = "Age", max_age = 90 * 24 * 60 * 60 }
    }
  }]
}

output "database_id" {
  value = cloudflare_d1_database.app.id
}

data "cloudflare_zone" "host" {
  for_each = toset(concat(values(var.hosts), values(var.routed_hosts), [var.mail_domain]))
  filter = {
    name    = each.value
    account = { id = var.account_id }
  }
}

# The Worker answers before anything is looked up at this address (100:: is
# IPv6's discard prefix), but Cloudflare only sees requests for names it proxies.
resource "cloudflare_dns_record" "host" {
  for_each = var.hosts
  zone_id  = data.cloudflare_zone.host[each.value].zone_id
  name     = each.key
  type     = "AAAA"
  content  = "100::"
  proxied  = true
  ttl      = 1
  comment  = "Presio on Workers (infra/)"
}

resource "cloudflare_workers_route" "host" {
  for_each = merge(var.hosts, var.routed_hosts)
  zone_id  = data.cloudflare_zone.host[each.value].zone_id
  pattern  = "${each.key}/*"
  script   = cloudflare_worker.app.name
}

output "preview_database_id" {
  value = cloudflare_d1_database.preview.id
}

# Lets the Worker send mail from this domain. Cloudflare adds the records it needs
# under cf-bounce.<domain>, so another sender on the same domain keeps working.
resource "cloudflare_email_sending_subdomain" "mail" {
  zone_id = data.cloudflare_zone.host[var.mail_domain].zone_id
  name    = var.mail_domain
}
