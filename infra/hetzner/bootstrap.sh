#!/usr/bin/env bash
# Idempotent Ubuntu 24.04 LTS bootstrap for RuvNet Brain Hosted MCP on Hetzner Cloud (CPX31 / CPX41).
# Security posture:
#   - UFW firewall: 80/tcp + 443/tcp public ONLY; SSH restricted to Tailscale interface (tailscale0).
#   - 4 GB swapfile for memory headroom during blue/green corpus handoffs.
#   - unattended-upgrades enabled for automatic security patching.
#   - Dedicated unprivileged `ruvnet` system user.
#   - Node.js 22 LTS + Caddy auto-TLS + hardened systemd units.
#   - Zero GitHub/CI write credentials on host (pull-only Ed25519-verified updates).

set -euo pipefail

APP_DIR="${RUVNET_APP_DIR:-/opt/ruvnet-brain}"
DATA_DIR="${RUVNET_DATA_DIR:-/var/lib/ruvnet-brain}"
ETC_DIR="${RUVNET_ETC_DIR:-/etc/ruvnet-brain}"
SWAP_FILE="/swapfile"
SWAP_SIZE_GB="4"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log() {
  printf '[bootstrap] %s\n' "$*"
}

require_root() {
  if [[ "${EUID}" -ne 0 ]]; then
    echo "ERROR: bootstrap.sh must be run as root (use sudo)." >&2
    exit 1
  fi
}

install_base_packages() {
  log "Installing base packages and unattended-upgrades..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq \
    ca-certificates \
    curl \
    gnupg \
    jq \
    unzip \
    ufw \
    util-linux \
    unattended-upgrades \
    apt-listchanges

  dpkg-reconfigure -f noninteractive unattended-upgrades || true
  systemctl enable --now unattended-upgrades
}

configure_swap() {
  if swapon --show | grep -q "${SWAP_FILE}"; then
    log "Swapfile ${SWAP_FILE} already active."
    return 0
  fi

  if [[ ! -f "${SWAP_FILE}" ]]; then
    log "Creating ${SWAP_SIZE_GB}G swapfile at ${SWAP_FILE}..."
    fallocate -l "${SWAP_SIZE_GB}G" "${SWAP_FILE}"
    chmod 600 "${SWAP_FILE}"
    mkswap "${SWAP_FILE}"
  fi

  swapon "${SWAP_FILE}"
  if ! grep -q "^${SWAP_FILE} " /etc/fstab; then
    printf '%s none swap sw 0 0\n' "${SWAP_FILE}" >> /etc/fstab
  fi
  sysctl -w vm.swappiness=10 >/dev/null
  printf 'vm.swappiness=10\n' > /etc/sysctl.d/99-ruvnet-swap.conf
}

install_tailscale() {
  if command -v tailscale >/dev/null 2>&1; then
    log "Tailscale already installed."
  else
    log "Installing Tailscale for private admin SSH..."
    curl -fsSL https://tailscale.com/install.sh | sh
  fi
  systemctl enable --now tailscaled
}

configure_firewall() {
  log "Configuring UFW firewall (80/443 public only; SSH restricted to tailscale0)..."
  ufw --force default deny incoming
  ufw --force default allow outgoing
  ufw allow 80/tcp comment 'Caddy ACME HTTP'
  ufw allow 443/tcp comment 'Caddy HTTPS MCP'
  ufw allow in on tailscale0 to any port 22 proto tcp comment 'Admin SSH over Tailscale only'

  # Remove any legacy public SSH rule if Tailscale is already up; otherwise preserve bootstrap operator IP
  if ip link show tailscale0 >/dev/null 2>&1 && tailscale status >/dev/null 2>&1; then
    ufw --force delete allow 22/tcp >/dev/null 2>&1 || true
    ufw --force delete allow OpenSSH >/dev/null 2>&1 || true
  else
    local bootstrap_ip="${BOOTSTRAP_SSH_IP:-${SSH_CLIENT%% *}}"
    if [[ -n "${bootstrap_ip}" ]]; then
      ufw allow from "${bootstrap_ip}" to any port 22 proto tcp comment 'Bootstrap admin SSH until Tailscale up'
    fi
    log "WARNING: tailscale0 is not up yet. Preserved SSH for ${bootstrap_ip:-none}; run 'tailscale up --ssh' then re-run bootstrap.sh to close non-Tailscale port 22."
  fi

  ufw --force enable
}

create_user_and_dirs() {
  if ! id -u ruvnet >/dev/null 2>&1; then
    log "Creating system user 'ruvnet'..."
    useradd --system --no-create-home --shell /usr/sbin/nologin ruvnet
  fi

  install -d -o root -g root -m 0755 \
    "${APP_DIR}" \
    "${ETC_DIR}" \
    "${DATA_DIR}" \
    "${DATA_DIR}/staging" \
    "${DATA_DIR}/slots" \
    "${DATA_DIR}/slots/blue" \
    "${DATA_DIR}/slots/green"
  install -d -o ruvnet -g ruvnet -m 0755 "${DATA_DIR}/run"

  if [[ ! -f "${ETC_DIR}/env" ]]; then
    cat > "${ETC_DIR}/env" <<'EOF'
# Environment configuration for RuvNet Brain Hosted MCP
# Populate RUVNET_MANIFEST_URL and RUVNET_NTFY_URL before starting corpus-pull.
RUVNET_DATA_DIR=/var/lib/ruvnet-brain
RUVNET_WORKER_SOCKET=/var/lib/ruvnet-brain/run/worker-current.sock
RUVNET_SIGNING_PUBKEY=/etc/ruvnet-brain/corpus-signing.pub.pem
RUVNET_MANIFEST_URL=https://github.com/stuinfla/ruvnet-brain/releases/latest/download/corpus-manifest.json
# RUVNET_NTFY_URL=https://ntfy.sh/your-private-ruvnet-ops-topic
EOF
    chmod 0640 "${ETC_DIR}/env"
    chown root:ruvnet "${ETC_DIR}/env"
  fi
}

install_node22() {
  if command -v node >/dev/null 2>&1 && node -v | grep -qE '^v22\.'; then
    log "Node.js 22 already installed ($(node -v))."
    return 0
  fi

  log "Installing Node.js 22 LTS..."
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list
  apt-get update -qq
  apt-get install -y -qq nodejs
}

install_caddy() {
  if command -v caddy >/dev/null 2>&1; then
    log "Caddy already installed ($(caddy version))."
  else
    log "Installing Caddy..."
    apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
      | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
      > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq
    apt-get install -y -qq caddy
  fi

  install -d -o caddy -g caddy -m 0750 /var/log/caddy
  if [[ -f "${SCRIPT_DIR}/Caddyfile" ]]; then
    install -m 0644 "${SCRIPT_DIR}/Caddyfile" /etc/caddy/Caddyfile
    caddy validate --config /etc/caddy/Caddyfile
  fi
  systemctl enable --now caddy
  systemctl reload caddy || true
}

install_systemd_units() {
  log "Installing systemd service and timer units..."
  local units=(
    "ruvnet-mcp-frontend.service"
    "ruvnet-mcp-worker@.service"
    "ruvnet-corpus-pull.service"
    "ruvnet-corpus-pull.timer"
    "ruvnet-health-watchdog.service"
    "ruvnet-health-watchdog.timer"
  )

  for unit in "${units[@]}"; do
    if [[ -f "${SCRIPT_DIR}/${unit}" ]]; then
      install -m 0644 "${SCRIPT_DIR}/${unit}" "/etc/systemd/system/${unit}"
    fi
  done

  systemctl daemon-reload
  systemctl enable --now ruvnet-corpus-pull.timer
  systemctl enable ruvnet-mcp-frontend.service
}

main() {
  require_root
  install_base_packages
  configure_swap
  install_tailscale
  configure_firewall
  create_user_and_dirs
  install_node22
  install_caddy
  install_systemd_units
  log "Bootstrap complete. Place Ed25519 public key at ${ETC_DIR}/corpus-signing.pub.pem, configure ${ETC_DIR}/env, and run: systemctl start ruvnet-corpus-pull.service"
}

main "$@"
