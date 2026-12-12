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
SUMS_FILE="SHA256SUMS.txt"
SIG_FILE="SHA256SUMS.sig"
ZIP_ASSET="ruvnet-brain.zip"
ZIP_SIG_ASSET="ruvnet-brain.zip.sig"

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

try_fetch_file() {
  url="$1"
  dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "$dest" "$url" 2>/dev/null
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$dest" "$url" 2>/dev/null
  else
    return 1
  fi
}

verify_ed25519_file() {
  payload_path="$1"
  sig_path="$2"
  label="$3"
  pubkey_pem="${RUVNET_BRAIN_RELEASE_PUBKEY_PEM:-$DEFAULT_PUBKEY_PEM}"

  if ! command -v node >/dev/null 2>&1; then
    printf 'Error: Node.js (>=22.22.2) is required for Ed25519 signature verification.\n' >&2
    return 1
  fi

  RUVNET_VERIFY_PUBKEY="$pubkey_pem" \
  RUVNET_VERIFY_PAYLOAD="$payload_path" \
  RUVNET_VERIFY_SIG="$sig_path" \
  RUVNET_VERIFY_LABEL="$label" \
  node -e '
    const fs = require("node:fs");
    const crypto = require("node:crypto");

    const pubPem = process.env.RUVNET_VERIFY_PUBKEY;
    const payloadPath = process.env.RUVNET_VERIFY_PAYLOAD;
    const sigPath = process.env.RUVNET_VERIFY_SIG;
    const label = process.env.RUVNET_VERIFY_LABEL || payloadPath;

    const payloadBuf = fs.readFileSync(payloadPath);
    const sigRaw = fs.readFileSync(sigPath);
    const pubKey = crypto.createPublicKey(pubPem);

    let sigOk = false;
    try {
      sigOk = crypto.verify(null, payloadBuf, pubKey, sigRaw);
    } catch (_) {
      sigOk = false;
    }
    if (!sigOk) {
      try {
        const sigText = sigRaw.toString("utf8").trim();
        if (/^[A-Za-z0-9+/=\r\n]+$/.test(sigText)) {
          sigOk = crypto.verify(null, payloadBuf, pubKey, Buffer.from(sigText, "base64"));
        }
      } catch (_) {
        sigOk = false;
      }
    }
    if (!sigOk) {
      console.error("FAIL: Ed25519 signature verification failed for " + label);
      process.exit(1);
    }
    console.log("OK: Ed25519 signature verified for " + label);
  '
}

verify_sha256_entry() {
  sums_path="$1"
  artifact_path="$2"
  artifact_name="$3"

  RUVNET_VERIFY_SUMS="$sums_path" \
  RUVNET_VERIFY_ARTIFACT="$artifact_path" \
  RUVNET_VERIFY_NAME="$artifact_name" \
  node -e '
    const fs = require("node:fs");
    const crypto = require("node:crypto");

    const sumsPath = process.env.RUVNET_VERIFY_SUMS;
    const artifactPath = process.env.RUVNET_VERIFY_ARTIFACT;
    const artifactName = process.env.RUVNET_VERIFY_NAME;

    const lines = fs.readFileSync(sumsPath, "utf8").split(/\r?\n/);
    let expectedHash = null;
    for (const line of lines) {
      const m = /^\s*([0-9a-fA-F]{64})\s+[* ]?(.+?)\s*$/.exec(line);
      if (m && (m[2] === artifactName || m[2] === "./" + artifactName)) {
        expectedHash = m[1].toLowerCase();
        break;
      }
    }
    if (!expectedHash) {
      console.error("FAIL: " + artifactName + " not found in SHA256SUMS.txt");
      process.exit(1);
    }

    const actualHash = crypto.createHash("sha256").update(fs.readFileSync(artifactPath)).digest("hex").toLowerCase();
    const expectedBuf = Buffer.from(expectedHash, "hex");
    const actualBuf = Buffer.from(actualHash, "hex");
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      console.error("FAIL: SHA-256 mismatch for " + artifactName + " (expected " + expectedHash + ", got " + actualHash + ")");
      process.exit(1);
    }
    console.log("OK: SHA-256 verified for " + artifactName + " (" + actualHash.slice(0, 12) + "...)");
  '
}

find_tgz_in_sums() {
  sums_path="$1"
  preferred_name="$2"
  RUVNET_VERIFY_SUMS="$sums_path" \
  RUVNET_PREFERRED_TGZ="$preferred_name" \
  node -e '
    const fs = require("node:fs");
    const sumsPath = process.env.RUVNET_VERIFY_SUMS;
    const preferred = process.env.RUVNET_PREFERRED_TGZ || "";
    const lines = fs.readFileSync(sumsPath, "utf8").split(/\r?\n/);
    const names = [];
    for (const line of lines) {
      const m = /^\s*[0-9a-fA-F]{64}\s+[* ]?(.+?)\s*$/.exec(line);
      if (m) names.push(m[1].replace(/^\.\//, ""));
    }
    if (preferred && names.includes(preferred)) {
      process.stdout.write(preferred);
      process.exit(0);
    }
    const found = names.find((n) => /^ruvnet-brain-[^/]+\.tgz$/.test(n));
    if (found) process.stdout.write(found);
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
    case "$VERSION_TAG" in
      [0-9]*.[0-9]*.[0-9]*) VERSION_TAG="v${VERSION_TAG}" ;;
    esac
    RELEASE_BASE="https://github.com/${REPO}/releases/download/${VERSION_TAG}"
    RELEASE_LABEL="$VERSION_TAG"
    VERSION_NUM="${VERSION_TAG#v}"
    TGZ_ASSET="ruvnet-brain-${VERSION_NUM}.tgz"
  else
    RELEASE_BASE="https://github.com/${REPO}/releases/latest/download"
    RELEASE_LABEL="latest"
    TGZ_ASSET="ruvnet-brain-<version>.tgz"
  fi

  SUMS_URL="${RELEASE_BASE}/${SUMS_FILE}"
  SIG_URL="${RELEASE_BASE}/${SIG_FILE}"
  TGZ_URL="${RELEASE_BASE}/${TGZ_ASSET}"
  ZIP_URL="${RELEASE_BASE}/${ZIP_ASSET}"
  ZIP_SIG_URL="${RELEASE_BASE}/${ZIP_SIG_ASSET}"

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
    printf '    signature:   %s (optional when present)\n' "$SIG_URL"
    printf '    package tgz: %s\n' "$TGZ_URL"
    printf '    bundle zip:  %s\n' "$ZIP_URL"
    printf '    bundle sig:  %s\n' "$ZIP_SIG_URL"
    printf '  Verification:\n'
    printf '    1. Package mode: Ed25519 verify %s against %s (when present) + SHA-256 verify %s against %s\n' "$SUMS_FILE" "$SIG_FILE" "$TGZ_ASSET" "$SUMS_FILE"
    printf '    2. Bundle fallback: Ed25519 verify %s against %s via node crypto.verify(null, ...)\n' "$ZIP_ASSET" "$ZIP_SIG_ASSET"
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
    printf 'Error: Node.js (>=22.22.2) is required. Install Node.js 24 LTS from https://nodejs.org and re-run.\n' >&2
    return 1
  fi

  TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ruvnet-brain-install.XXXXXX")"
  trap 'rm -rf "$TMP_DIR"' EXIT HUP INT TERM

  INSTALLER_SCRIPT=""
  EXTRACT_DIR="${TMP_DIR}/extract"
  mkdir -p "$EXTRACT_DIR"

  if try_fetch_file "$SUMS_URL" "${TMP_DIR}/${SUMS_FILE}"; then
    if try_fetch_file "$SIG_URL" "${TMP_DIR}/${SIG_FILE}"; then
      printf 'Verifying Ed25519 signature for %s...\n' "$SUMS_FILE"
      verify_ed25519_file "${TMP_DIR}/${SUMS_FILE}" "${TMP_DIR}/${SIG_FILE}" "$SUMS_FILE"
    fi

    PREFERRED_TGZ=""
    if [ -n "$VERSION_TAG" ]; then
      PREFERRED_TGZ="$TGZ_ASSET"
    fi
    RESOLVED_TGZ="$(find_tgz_in_sums "${TMP_DIR}/${SUMS_FILE}" "$PREFERRED_TGZ")"
    if [ -n "$RESOLVED_TGZ" ]; then
      if ! command -v tar >/dev/null 2>&1; then
        printf 'Error: tar is required to extract %s.\n' "$RESOLVED_TGZ" >&2
        return 1
      fi
      printf 'Downloading %s (%s)...\n' "$RESOLVED_TGZ" "$RELEASE_LABEL"
      fetch_file "${RELEASE_BASE}/${RESOLVED_TGZ}" "${TMP_DIR}/${RESOLVED_TGZ}"
      verify_sha256_entry "${TMP_DIR}/${SUMS_FILE}" "${TMP_DIR}/${RESOLVED_TGZ}" "$RESOLVED_TGZ"
      tar -xzf "${TMP_DIR}/${RESOLVED_TGZ}" -C "$EXTRACT_DIR"
    fi
  fi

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
    printf 'Downloading signed release bundle %s + %s (%s)...\n' "$ZIP_ASSET" "$ZIP_SIG_ASSET" "$RELEASE_LABEL"
    fetch_file "$ZIP_URL" "${TMP_DIR}/${ZIP_ASSET}"
    fetch_file "$ZIP_SIG_URL" "${TMP_DIR}/${ZIP_SIG_ASSET}"
    verify_ed25519_file "${TMP_DIR}/${ZIP_ASSET}" "${TMP_DIR}/${ZIP_SIG_ASSET}" "$ZIP_ASSET"

    if command -v unzip >/dev/null 2>&1; then
      unzip -q "${TMP_DIR}/${ZIP_ASSET}" -d "$EXTRACT_DIR"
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
    fi
  fi

  if [ -z "$INSTALLER_SCRIPT" ]; then
    if command -v npx >/dev/null 2>&1; then
      set -- --yes ruvnet-brain@latest --profile "$PROFILE"
      if [ "$LOCAL_FLAG" -eq 1 ]; then
        set -- "$@" --local
      fi
      if [ -n "$VERSION_TAG" ]; then
        set -- "$@" --version "$VERSION_TAG"
      fi
      npx "$@"
      return $?
    fi
    printf 'Error: extracted archive does not contain bin/install.mjs and npx is unavailable.\n' >&2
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
