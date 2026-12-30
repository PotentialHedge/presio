# Production. The host names are in worker/wrangler.jsonc (PUBLIC_BASE_URLS) too.
environment  = "production"
state_bucket = "presio-tofu-state"
worker_name  = "presio"
mail_domain  = "presio.xyz"

hosts = {
  "next.presio.xyz"    = "presio.xyz"
  "staging.presio.xyz" = "presio.xyz"
  "staging.presio.ch"  = "presio.ch"
}

# Their records still point at the old server: without these routes, it answers.
routed_hosts = {
  "presio.ch"  = "presio.ch"
  "presio.xyz" = "presio.xyz"
}
