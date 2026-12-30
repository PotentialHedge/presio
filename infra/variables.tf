variable "account_id" {
  description = "The Cloudflare account. infra/tofu.sh sets it from CLOUDFLARE_ACCOUNT_ID."
  type        = string
}

variable "environment" {
  description = "Which deployment this is: the name of its .tfvars file, and of its state."
  type        = string
}

variable "state_bucket" {
  description = "The R2 bucket the state is kept in."
  type        = string
}

variable "worker_name" {
  description = "The Worker's name, the same as in worker/wrangler.jsonc."
  type        = string
}

variable "hosts" {
  description = "The host names the Worker answers, each with the zone it is in. The zones must be in the account already."
  type        = map(string)
}

variable "routed_hosts" {
  description = "Like hosts, for names whose DNS record is kept elsewhere. Only the route is made."
  type        = map(string)
  default     = {}
}

variable "mail_domain" {
  description = "The domain account emails are sent from: a zone in the account."
  type        = string
}
