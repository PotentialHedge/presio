# What becomes production. Until the cutover it only answers on a test address.
environment  = "production"
state_bucket = "presio-tofu-state"
worker_name  = "presio"

hosts = {
  "next.presio.xyz" = "presio.xyz"
}
