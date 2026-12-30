#!/usr/bin/env bash
# Runs OpenTofu for one environment: infra/tofu.sh <environment> <plan|apply|…>
#
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID. The state bucket speaks
# S3, whose credentials R2 derives from the same token: its id, and the SHA-256
# of its value.
set -euo pipefail
cd "$(dirname "$0")"

environment=${1:?usage: infra/tofu.sh <environment> <command> [options]}
command=${2:?usage: infra/tofu.sh <environment> <command> [options]}
shift 2
: "${CLOUDFLARE_API_TOKEN:?}" "${CLOUDFLARE_ACCOUNT_ID:?}"

api=https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID
# Through stdin, so the token isn't on a command line.
token_id=$(curl -fsS -H @- "$api/tokens/verify" <<<"Authorization: Bearer $CLOUDFLARE_API_TOKEN" |
  sed -E 's/.*"id": ?"([0-9a-f]+)".*/\1/')

export AWS_ACCESS_KEY_ID=$token_id
AWS_SECRET_ACCESS_KEY=$(printf %s "$CLOUDFLARE_API_TOKEN" | shasum -a 256 | cut -d' ' -f1)
export AWS_SECRET_ACCESS_KEY
export AWS_ENDPOINT_URL_S3=https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com
export TF_VAR_account_id=$CLOUDFLARE_ACCOUNT_ID
export TF_DATA_DIR=.terraform/$environment

tofu init -input=false -var-file="$environment.tfvars" >&2
case $command in
  plan | apply | destroy | import | refresh | console) exec tofu "$command" -var-file="$environment.tfvars" "$@" ;;
  *) exec tofu "$command" "$@" ;;
esac
