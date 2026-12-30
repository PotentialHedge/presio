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

data "cloudflare_zone" "host" {
  for_each = toset(values(var.hosts))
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
  for_each = var.hosts
  zone_id  = data.cloudflare_zone.host[each.value].zone_id
  pattern  = "${each.key}/*"
  script   = cloudflare_worker.app.name
}
