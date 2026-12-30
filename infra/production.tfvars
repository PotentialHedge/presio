# What becomes production. Until the cutover it answers on test addresses only;
# add one here and in worker/wrangler.jsonc (PUBLIC_BASE_URLS).
environment  = "production"
state_bucket = "presio-tofu-state"
worker_name  = "presio"
mail_domain  = "presio.xyz"

hosts = {
  "next.presio.xyz"    = "presio.xyz"
  "staging.presio.xyz" = "presio.xyz"
  "staging.presio.ch"  = "presio.ch"
}
