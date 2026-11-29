#!/bin/sh
# bin/install.sh — verified POSIX bootstrapper for RuvNet Brain.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/stuinfla/ruvnet-brain/main/bin/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/stuinfla/ruvnet-brain/main/bin/install.sh | sh -s -- --profile enterprise
#   sh bin/install.sh --dry-run --profile enterprise
#
# Wrapped in main() so a truncated download never executes partially.
# Zero privileged elevation anywhere; installs strictly under $HOME.

set -eu

REPO="stuinfla/ruvnet-brain"
ASSET_TARBALL="ruvnet-brain.tar.gz"
SUMS_FILE="SHA256SUMS.txt"
SIG_FILE="SHA256SUMS.sig"

# Embedded Ed25519 release verification public key (mirrors bin/install.mjs).
# Override with RUVNET_BRAIN_RELEASE_PUBKEY_PEM only for testing or key rotation.
DEFAULT_PUBKEY_PEM='-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAgse9TAtehXUvUfTrJFY2CCHiCbmelR8yCgS//sen5/w=
-----END PUBLIC KEY-----'

print_help() {
  cat <<'EOF'
RuvNet Brain — verified POSIX installer

Usage:
  sh bin/install.sh [options]

Options:
  --profile <builder|enterprise>  Install profile (default: builder)
  --local                         Force local corpus mode (no hosted MCP)
  --version <tag>                 Install a specific GitHub Release tag (e.g. vX.Y.Z)
  --dry-run                       Print planned URLs, verification steps, profile, and paths; write nothing
  --help, -h                      Show this help text

Environment:
  RUVNET_BRAIN_KB                 Override KB directory (default: ~/.cache/ruvnet-brain/kb)
  RUVNET_SETTINGS_FILE            Override settings file (default: ~/.config/ruvnet-brain/settings.json)
  RUVNET_BRAIN_RELEASE_PUBKEY_PEM Override Ed25519 public key PEM for signature verification
EOF
}

fetch_file() {
  url="$1"
  dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --retry-delay 1 -o "$dest" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$dest" "$url"
  else
    printf 'Error: curl or wget is required to download release assets.\n' >&2
    return 1
  fi
}

verify_release_artifacts() {
  sums_path="$1"
  sig_path="$2"
  tarball_path="$3"
  tarball_name="$4"
  pubkey_pem="${RUVNET_BRAIN_RELEASE_PUBKEY_PEM:-$DEFAULT_PUBKEY_PEM}"

  if ! command -v node >/dev/null 2>&1; then
    printf 'Error: Node.js (>=18) is required for Ed25519 signature and SHA-256 verification.\n' >&2
    return 1
  fi

  RUVNET_VERIFY_PUBKEY="$pubkey_pem" \
  RUVNET_VERIFY_SUMS="$sums_path" \
  RUVNET_VERIFY_SIG="$sig_path" \
  RUVNET_VERIFY_TARBALL="$tarball_path" \
  RUVNET_VERIFY_NAME="$tarball_name" \
  node -e '
    const fs = require("node:fs");
    const crypto = require("node:crypto");

    const pubPem = process.env.RUVNET_VERIFY_PUBKEY;
    const sumsPath = process.env.RUVNET_VERIFY_SUMS;
    const sigPath = process.env.RUVNET_VERIFY_SIG;
    const tarballPath = process.env.RUVNET_VERIFY_TARBALL;
    const tarballName = process.env.RUVNET_VERIFY_NAME;

    const sumsBuf = fs.readFileSync(sumsPath);
    const sigRaw = fs.readFileSync(sigPath);
    const pubKey = crypto.createPublicKey(pubPem);

    let sigOk = false;
    try {
      sigOk = crypto.verify(null, sumsBuf, pubKey, sigRaw);
    } catch (_) {
      sigOk = false;
    }
    if (!sigOk) {
      try {
        const sigText = sigRaw.toString("utf8").trim();
        if (/^[A-Za-z0-9+/=\r\n]+$/.test(sigText)) {
          sigOk = crypto.verify(null, sumsBuf, pubKey, Buffer.from(sigText, "base64"));
        }
      } catch (_) {
        sigOk = false;
      }
    }
    if (!sigOk) {
      console.error("FAIL: Ed25519 signature verification failed for SHA256SUMS.txt");
      process.exit(1);
    }

    const lines = sumsBuf.toString("utf8").split(/\r?\n/);
    let expectedHash = null;
    for (const line of lines) {
      const m = /^\s*([0-9a-fA-F]{64})\s+[* ]?(.+?)\s*$/.exec(line);
      if (m && (m[2] === tarballName || m[2] === "./" + tarballName)) {
        expectedHash = m[1].toLowerCase();
        break;
      }
    }
    if (!expectedHash) {
      console.error("FAIL: " + tarballName + " not found in SHA256SUMS.txt");
      process.exit(1);
    }

    const actualHash = crypto.createHash("sha256").update(fs.readFileSync(tarballPath)).digest("hex").toLowerCase();
    const expectedBuf = Buffer.from(expectedHash, "hex");
    const actualBuf = Buffer.from(actualHash, "hex");
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      console.error("FAIL: SHA-256 mismatch for " + tarballName + " (expected " + expectedHash + ", got " + actualHash + ")");
      process.exit(1);
    }

    console.log("OK: Ed25519 signature and SHA-256 verified (" + actualHash.slice(0, 12) + "...)");
  '
}

main() {
  PROFILE="builder"
  DRY_RUN=0
  LOCAL_FLAG=0
  VERSION_TAG=""

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --help|-h)
        print_help
        return 0
        ;;
      --dry-run)
        DRY_RUN=1
        shift
        ;;
      --local)
        LOCAL_FLAG=1
        shift
        ;;
      --profile)
        if [ "$#" -lt 2 ]; then
          printf 'Error: --profile requires a value (builder or enterprise).\n' >&2
          return 1
        fi
        PROFILE="$2"
        shift 2
        ;;
      --profile=*)
        PROFILE="${1#--profile=}"
        shift
        ;;
      --version)
        if [ "$#" -lt 2 ]; then
          printf 'Error: --version requires a release tag (e.g. vX.Y.Z).\n' >&2
          return 1
        fi
        VERSION_TAG="$2"
        shift 2
        ;;
      --version=*)
        VERSION_TAG="${1#--version=}"
        shift
        ;;
      *)
        printf 'Error: unknown option: %s\nRun with --help for usage.\n' "$1" >&2
        return 1
        ;;
    esac
  done

  case "$PROFILE" in
    builder|enterprise) ;;
    *)
      printf 'Error: invalid --profile "%s" (expected "builder" or "enterprise").\n' "$PROFILE" >&2
      return 1
      ;;
  esac

  if [ -n "$VERSION_TAG" ]; then
    RELEASE_BASE="https://github.com/${REPO}/releases/download/${VERSION_TAG}"
    RELEASE_LABEL="$VERSION_TAG"
  else
    RELEASE_BASE="https://github.com/${REPO}/releases/latest/download"
    RELEASE_LABEL="latest"
  fi

  SUMS_URL="${RELEASE_BASE}/${SUMS_FILE}"
  SIG_URL="${RELEASE_BASE}/${SIG_FILE}"
  TARBALL_URL="${RELEASE_BASE}/${ASSET_TARBALL}"

  KB_DIR="${RUVNET_BRAIN_KB:-${HOME}/.cache/ruvnet-brain/kb}"
  SETTINGS_FILE="${RUVNET_SETTINGS_FILE:-${HOME}/.config/ruvnet-brain/settings.json}"
  ADMIN_POLICY="/etc/ruvnet-brain/policy.json"

  if [ "$PROFILE" = "enterprise" ] || [ "$LOCAL_FLAG" -eq 1 ]; then
    CORPUS_MODE="local"
  else
    CORPUS_MODE="hosted"
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    printf 'RuvNet Brain — install.sh dry-run (no files written, no network requests)\n'
    printf '  Release:       %s\n' "$RELEASE_LABEL"
    printf '  Profile:       %s\n' "$PROFILE"
    printf '  Corpus mode:   %s\n' "$CORPUS_MODE"
    printf '  URLs:\n'
    printf '    checksums:   %s\n' "$SUMS_URL"
    printf '    signature:   %s\n' "$SIG_URL"
    printf '    tarball:     %s\n' "$TARBALL_URL"
    printf '  Verification:\n'
    printf '    1. Ed25519 verify %s against %s via node crypto.verify(null, ...)\n' "$SUMS_FILE" "$SIG_FILE"
    printf '    2. SHA-256 verify %s against %s before extraction\n' "$ASSET_TARBALL" "$SUMS_FILE"
    printf '  Target paths:\n'
    printf '    kb dir:      %s\n' "$KB_DIR"
    printf '    settings:    %s\n' "$SETTINGS_FILE"
    printf '    admin policy:%s (read-only; never modified)\n' "$ADMIN_POLICY"
    printf '  Installer cmd: node bin/install.mjs --profile %s' "$PROFILE"
    if [ "$LOCAL_FLAG" -eq 1 ]; then
      printf ' --local'
    fi
    if [ -n "$VERSION_TAG" ]; then
      printf ' --version %s' "$VERSION_TAG"
    fi
    printf '\n'
    return 0
  fi

  if ! command -v node >/dev/null 2>&1; then
    printf 'Error: Node.js (>=18) is required. Install Node.js from https://nodejs.org and re-run.\n' >&2
    return 1
  fi
  if ! command -v tar >/dev/null 2>&1; then
    printf 'Error: tar is required to extract %s.\n' "$ASSET_TARBALL" >&2
    return 1
  fi

  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ruvnet-brain-install.XXXXXX")"
  trap 'rm -rf "$TMP_DIR"' EXIT HUP INT TERM

  printf 'Downloading release checksums and signature (%s)...\n' "$RELEASE_LABEL"
  fetch_file "$SUMS_URL" "${TMP_DIR}/${SUMS_FILE}"
  fetch_file "$SIG_URL" "${TMP_DIR}/${SIG_FILE}"

  printf 'Downloading %s...\n' "$ASSET_TARBALL"
  fetch_file "$TARBALL_URL" "${TMP_DIR}/${ASSET_TARBALL}"

  printf 'Verifying Ed25519 signature and SHA-256 digest...\n'
  verify_release_artifacts \
    "${TMP_DIR}/${SUMS_FILE}" \
    "${TMP_DIR}/${SIG_FILE}" \
    "${TMP_DIR}/${ASSET_TARBALL}" \
    "$ASSET_TARBALL"

  EXTRACT_DIR="${TMP_DIR}/extract"
  mkdir -p "$EXTRACT_DIR"
  tar -xzf "${TMP_DIR}/${ASSET_TARBALL}" -C "$EXTRACT_DIR"

  INSTALLER_SCRIPT=""
  if [ -f "${EXTRACT_DIR}/bin/install.mjs" ]; then
    INSTALLER_SCRIPT="${EXTRACT_DIR}/bin/install.mjs"
  else
    for candidate in "${EXTRACT_DIR}"/*/bin/install.mjs; do
      if [ -f "$candidate" ]; then
        INSTALLER_SCRIPT="$candidate"
        break
      fi
    done
  fi

  if [ -z "$INSTALLER_SCRIPT" ]; then
    printf 'Error: extracted archive does not contain bin/install.mjs.\n' >&2
    return 1
  fi

  set -- "$INSTALLER_SCRIPT" --profile "$PROFILE"
  if [ "$LOCAL_FLAG" -eq 1 ]; then
    set -- "$@" --local
  fi
  if [ -n "$VERSION_TAG" ]; then
    set -- "$@" --version "$VERSION_TAG"
  fi

  node "$@"
}

main "$@"
