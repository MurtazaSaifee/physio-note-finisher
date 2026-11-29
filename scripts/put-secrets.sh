#!/usr/bin/env bash
# Puts the backend's three secrets into SSM Parameter Store as SecureStrings,
# where the Lambdas read them at start-up (/physio/<environment>/<NAME>).
#
#   scripts/put-secrets.sh                 # production, ap-south-1
#   scripts/put-secrets.sh staging         # another environment
#
# - JWT_ACCESS_SECRET / JWT_REFRESH_SECRET: generated here (48 random bytes),
#   only if missing, because replacing them signs everyone out.
#   Pass --rotate-jwt to replace them anyway.
# - SARVAM_API_KEY: typed at a hidden prompt; press Enter to keep the
#   current value.
#
# Values never appear on a command line, in shell history, or on screen:
# each one goes to the AWS CLI through a private temporary file.
set -euo pipefail

environment="production"
rotate_jwt="false"
for arg in "$@"; do
  case "$arg" in
    --rotate-jwt) rotate_jwt="true" ;;
    staging | production) environment="$arg" ;;
    *) echo "usage: $0 [staging|production] [--rotate-jwt]" >&2; exit 2 ;;
  esac
done

region="${AWS_REGION:-ap-south-1}"
prefix="/physio/${environment}"

umask 077
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

exists() {
  aws ssm get-parameter --region "$region" --name "$prefix/$1" \
    --query Parameter.Name --output text >/dev/null 2>&1
}

put() {
  local name="$1" value_file="$2"
  # SSM refuses --tags together with --overwrite, so tag only on create.
  if exists "$name"; then
    aws ssm put-parameter --region "$region" --name "$prefix/$name" \
      --type SecureString --overwrite --value "file://$value_file" >/dev/null
  else
    aws ssm put-parameter --region "$region" --name "$prefix/$name" \
      --type SecureString --value "file://$value_file" \
      --tags "Key=Project,Value=physio-note-finisher" >/dev/null
  fi
  echo "  ✓ $prefix/$name"
}

echo "Account: $(aws sts get-caller-identity --query Account --output text)  Region: $region"
echo

for name in JWT_ACCESS_SECRET JWT_REFRESH_SECRET; do
  if exists "$name" && [ "$rotate_jwt" != "true" ]; then
    echo "  = $prefix/$name already set (kept)"
    continue
  fi
  openssl rand -base64 48 | tr -d '\n' >"$tmp_dir/$name"
  put "$name" "$tmp_dir/$name"
done

if exists SARVAM_API_KEY; then
  prompt="Sarvam API key (Enter keeps the current one): "
else
  prompt="Sarvam API key: "
fi
read -r -s -p "$prompt" sarvam_key
echo
if [ -n "$sarvam_key" ]; then
  printf '%s' "$sarvam_key" >"$tmp_dir/sarvam"
  unset sarvam_key
  put SARVAM_API_KEY "$tmp_dir/sarvam"
elif exists SARVAM_API_KEY; then
  echo "  = $prefix/SARVAM_API_KEY kept"
else
  echo "✗ No Sarvam key given; voice notes will fail until one is set." >&2
  exit 1
fi

echo
echo "Done. Running Lambdas pick up new values on their next cold start."
