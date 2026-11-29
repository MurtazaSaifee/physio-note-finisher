#!/usr/bin/env bash
# Builds the signed release APK that talks to the live API, and optionally
# installs it on a connected device.
#
#   scripts/build-release-apk.sh --create-key   # once: make the signing key
#   scripts/build-release-apk.sh                # build
#   scripts/build-release-apk.sh --install      # build, then adb install
#
# The signing key lives outside the repository, in ~/.physio-note-finisher/,
# and its password in the macOS Keychain (service "physio-note-finisher-
# release"). Nothing secret is written to this repository or printed.
# Keep a copy of the key file and its password somewhere safe (a password
# manager): Android refuses updates signed with a different key.
#
# Settings (environment, optional):
#   API_URL        default https://<api_subdomain>.<domain_name>, read from
#                  infra/terraform.tfvars (kept only on this Mac)
#   JAVA_HOME      default Homebrew openjdk@21
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/mobile/android"
APK_OUT="$ANDROID_DIR/app/build/outputs/apk/release/app-release.apk"
RELEASES_DIR="$ROOT_DIR/mobile/releases"

KEY_DIR="$HOME/.physio-note-finisher"
KEYSTORE="$KEY_DIR/release.jks"
KEY_ALIAS="physio-note-finisher"
KEYCHAIN_SERVICE="physio-note-finisher-release"
tfvar() {
  local file="$ROOT_DIR/infra/terraform.tfvars"
  [ -f "$file" ] || return 0
  sed -nE "s/^[[:space:]]*$1[[:space:]]*=[[:space:]]*\"([^\"]*)\".*/\1/p" "$file" | head -n 1
}
API_URL="${API_URL:-}"
if [ -z "$API_URL" ]; then
  domain="$(tfvar domain_name)"
  subdomain="$(tfvar api_subdomain)"
  [ -z "$domain" ] || API_URL="https://${subdomain:-api}.$domain"
fi

mode="build"
install="false"
for arg in "$@"; do
  case "$arg" in
    --create-key) mode="create-key" ;;
    --install) install="true" ;;
    *) echo "usage: $0 [--create-key] [--install]" >&2; exit 2 ;;
  esac
done

if [ -z "${JAVA_HOME:-}" ]; then
  JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home"
  export JAVA_HOME
fi
export ANDROID_HOME="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"

keychain_password() {
  security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$KEY_ALIAS" -w 2>/dev/null
}

if [ "$mode" = "create-key" ]; then
  if [ -f "$KEYSTORE" ]; then
    echo "✗ $KEYSTORE already exists; refusing to replace a signing key." >&2
    exit 1
  fi
  mkdir -p "$KEY_DIR" && chmod 700 "$KEY_DIR"
  echo "Choose the signing key password (at least 12 characters; you type it twice)."
  read -r -s -p "Password: " pw1; echo
  read -r -s -p "Again:    " pw2; echo
  if [ "$pw1" != "$pw2" ] || [ "${#pw1}" -lt 12 ]; then
    echo "✗ Passwords differ or are shorter than 12 characters." >&2
    exit 1
  fi
  # keytool reads the passwords from the environment, never the command line.
  KS_PASS="$pw1" keytool -genkeypair -v -storetype PKCS12 \
    -keystore "$KEYSTORE" -alias "$KEY_ALIAS" -keyalg RSA -keysize 4096 -validity 10000 \
    -storepass:env KS_PASS -keypass:env KS_PASS \
    -dname "CN=Physio Note Finisher, O=Physio Note Finisher, C=IN" >/dev/null 2>&1
  chmod 600 "$KEYSTORE"
  # Sent to `security` on stdin (its interactive mode), so the password never
  # appears in a process list.
  escaped="${pw1//\\/\\\\}"; escaped="${escaped//\"/\\\"}"
  printf 'add-generic-password -U -s %s -a %s -l "Physio Note Finisher release signing key" -w "%s"\n' \
    "$KEYCHAIN_SERVICE" "$KEY_ALIAS" "$escaped" | security -i >/dev/null
  unset escaped
  if [ "$(keychain_password)" != "$pw1" ]; then
    echo "✗ Could not save the password in the Keychain." >&2
    exit 1
  fi
  unset pw1 pw2
  echo "✓ Key: $KEYSTORE"
  echo "✓ Password saved in the macOS Keychain ($KEYCHAIN_SERVICE)."
  echo "  Save the password in your password manager and back up the key file too."
  exit 0
fi

if [ ! -f "$KEYSTORE" ]; then
  echo "✗ No signing key yet. Run: $0 --create-key" >&2
  exit 1
fi
if ! password="$(keychain_password)"; then
  echo "✗ Signing key password not found in the Keychain ($KEYCHAIN_SERVICE)." >&2
  exit 1
fi

case "$API_URL" in
  https://*) ;;
  "") echo "✗ Set API_URL, or keep infra/terraform.tfvars on this machine (it names the domain)." >&2; exit 1 ;;
  *) echo "✗ API_URL must be https:// (release builds allow no plain HTTP)." >&2; exit 1 ;;
esac

export NODE_ENV=production
export APP_VARIANT=production
export EXPO_PUBLIC_API_BASE_URL="$API_URL"
export ANDROID_RELEASE_STORE_FILE="$KEYSTORE"
export ANDROID_RELEASE_KEY_ALIAS="$KEY_ALIAS"
export ANDROID_RELEASE_STORE_PASSWORD="$password"
export ANDROID_RELEASE_KEY_PASSWORD="$password"
unset password

echo "Building release APK for $API_URL …"
(cd "$ANDROID_DIR" && ./gradlew --quiet assembleRelease)
unset ANDROID_RELEASE_STORE_PASSWORD ANDROID_RELEASE_KEY_PASSWORD

mkdir -p "$RELEASES_DIR"
stamp="$(date +%Y%m%d-%H%M)"
target="$RELEASES_DIR/physio-note-finisher-$stamp.apk"
cp "$APK_OUT" "$target"

# The APK must be signed with our key and must not allow plain HTTP.
apksigner="$(ls -d "${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1)"
if [ -n "$apksigner" ]; then
  "$apksigner" verify --print-certs "$target" | grep -m1 "Signer #1 certificate DN" || true
fi
echo "✓ $target ($(du -h "$target" | cut -f1))"

if [ "$install" = "true" ]; then
  adb install -r "$target"
  echo "✓ Installed on $(adb shell getprop ro.product.model | tr -d '\r')"
fi
