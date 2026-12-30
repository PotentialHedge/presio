terraform {
  required_version = ">= 1.10"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "5.30.0"
    }
  }

  # An R2 bucket, made by hand (worker/README.md). infra/tofu.sh passes its address and
  # credentials in the environment.
  backend "s3" {
    bucket       = var.state_bucket
    key          = "${var.environment}.tfstate"
    region       = "auto"
    use_lockfile = true

    skip_credentials_validation = true
    skip_metadata_api_check     = true
    skip_region_validation      = true
    skip_requesting_account_id  = true
    skip_s3_checksum            = true
  }
}

# Reads CLOUDFLARE_API_TOKEN.
provider "cloudflare" {}
