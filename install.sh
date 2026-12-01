#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUNTIME_DIR="$ROOT/.runtime"
LOCAL_NODE="$RUNTIME_DIR/node/bin/node"
STATE_FILE="$ROOT/.install-state"
NODE_VERSION=${SECRET_SAUCE_NODE_VERSION:-26.13.0}
MODE=install

if ! printf '%s' "$NODE_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  printf 'Invalid Node version: %s\n' "$NODE_VERSION" >&2
  exit 1
fi

usage() {
  printf '%s\n' \
    "Secret Sauce installer" \
    "" \
    "Usage: ./install.sh [--check | --local]" \
    "" \
    "  (no option)  Use a compatible system Node.js, or install Node locally." \
    "  --check      Check dependencies without changing anything." \
    "  --local      Install a project-local Node.js runtime even if system Node works." \
    "  --help       Show this help." \
    "" \
    "This installer never uses sudo."
}

for argument in "$@"; do
  case "$argument" in
    --check) MODE=check ;;
    --local) MODE=local ;;
    --help|-h) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$argument" >&2; usage >&2; exit 2 ;;
  esac
done

if [ "$(id -u)" -eq 0 ]; then
  printf 'Do not run this installer with sudo. It installs only inside this project.\n' >&2
  exit 1
fi

node_works() {
  [ -n "${1:-}" ] && [ -x "$1" ] || return 1
  "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' >/dev/null 2>&1
}

system_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
  fi
}

print_fix_ownership() {
  printf '\nIf a permission error persists, fix ownership once with:\n' >&2
  printf '  sudo chown -R %s:%s "%s"\n' "$(id -un)" "$(id -gn)" "$ROOT" >&2
  printf 'Do not run the installer or uninstaller itself with sudo.\n' >&2
}

write_state() {
  if ! printf 'mode=%s\nnode_version=%s\ninstalled_at=%s\n' \
    "$1" "$2" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" > "$STATE_FILE"; then
    printf 'Could not write %s.\n' "$STATE_FILE" >&2
    print_fix_ownership
    exit 1
  fi
  chmod 600 "$STATE_FILE" 2>/dev/null || true
}

check_ready() {
  if node_works "$LOCAL_NODE"; then
    printf 'Project Node: %s (%s)\n' "$("$LOCAL_NODE" --version)" "$LOCAL_NODE"
    return 0
  fi
  SYS_NODE=$(system_node || true)
  if node_works "$SYS_NODE"; then
    printf 'System Node: %s (%s)\n' "$("$SYS_NODE" --version)" "$SYS_NODE"
    return 0
  fi
  if [ -n "$SYS_NODE" ]; then
    printf 'System Node is too old: %s. Secret Sauce requires 22.13 or newer.\n' "$("$SYS_NODE" --version 2>/dev/null || printf unknown)"
  else
    printf 'Node.js was not found. Secret Sauce requires 22.13 or newer.\n'
  fi
  return 1
}

if [ "$MODE" = check ]; then
  if check_ready; then
    printf 'Dependencies are ready. Start with ./start.sh\n'
    exit 0
  fi
  printf 'Run ./install.sh to install a project-local runtime.\n'
  exit 1
fi

if node_works "$LOCAL_NODE"; then
  printf 'Project Node is already installed: %s\n' "$("$LOCAL_NODE" --version)"
  write_state local "$("$LOCAL_NODE" --version | sed 's/^v//')"
  printf 'Dependencies are ready. Start with ./start.sh\n'
  exit 0
fi

SYS_NODE=$(system_node || true)
if [ "$MODE" != local ] && node_works "$SYS_NODE"; then
  printf 'Using compatible system Node: %s\n' "$("$SYS_NODE" --version)"
  write_state system "$("$SYS_NODE" --version | sed 's/^v//')"
  printf 'Nothing else needs to be installed. Start with ./start.sh\n'
  exit 0
fi

if [ -n "$SYS_NODE" ] && ! node_works "$SYS_NODE"; then
  printf 'System Node %s is too old. Installing a project-local runtime.\n' "$("$SYS_NODE" --version 2>/dev/null || printf unknown)"
fi

command -v curl >/dev/null 2>&1 || { printf 'curl is required to download Node.js.\n' >&2; exit 1; }
command -v tar >/dev/null 2>&1 || { printf 'tar is required to unpack Node.js.\n' >&2; exit 1; }

case "$(uname -s)" in
  Darwin) NODE_OS=darwin ;;
  Linux) NODE_OS=linux ;;
  *) printf 'Automatic Node installation supports macOS and Linux. Install Node 22.13+ manually on this system.\n' >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64|amd64) NODE_ARCH=x64 ;;
  arm64|aarch64) NODE_ARCH=arm64 ;;
  *) printf 'Unsupported CPU architecture: %s\n' "$(uname -m)" >&2; exit 1 ;;
esac

printf 'Installing Node.js v%s for %s-%s inside this project…\n' "$NODE_VERSION" "$NODE_OS" "$NODE_ARCH"
mkdir -p "$RUNTIME_DIR"
DOWNLOAD_DIR="$RUNTIME_DIR/.download-$$"
ARCHIVE="node-v$NODE_VERSION-$NODE_OS-$NODE_ARCH.tar.gz"
BASE_URL="https://nodejs.org/dist/v$NODE_VERSION"
cleanup() { rm -rf "$DOWNLOAD_DIR"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
mkdir -p "$DOWNLOAD_DIR"

if ! curl -fL --retry 3 --proto '=https' --tlsv1.2 "$BASE_URL/SHASUMS256.txt" -o "$DOWNLOAD_DIR/SHASUMS256.txt"; then
  printf 'Could not download Node.js checksums. Check your internet connection.\n' >&2
  exit 1
fi
if ! curl -fL --retry 3 --proto '=https' --tlsv1.2 "$BASE_URL/$ARCHIVE" -o "$DOWNLOAD_DIR/$ARCHIVE"; then
  printf 'Could not download Node.js. Check your internet connection.\n' >&2
  exit 1
fi

EXPECTED=$(awk -v file="$ARCHIVE" '$2 == file { print $1 }' "$DOWNLOAD_DIR/SHASUMS256.txt")
if [ -z "$EXPECTED" ]; then
  printf 'The Node.js checksum file did not contain %s.\n' "$ARCHIVE" >&2
  exit 1
fi
if command -v shasum >/dev/null 2>&1; then
  ACTUAL=$(shasum -a 256 "$DOWNLOAD_DIR/$ARCHIVE" | awk '{ print $1 }')
elif command -v sha256sum >/dev/null 2>&1; then
  ACTUAL=$(sha256sum "$DOWNLOAD_DIR/$ARCHIVE" | awk '{ print $1 }')
else
  printf 'A SHA-256 tool (shasum or sha256sum) is required.\n' >&2
  exit 1
fi
if [ "$EXPECTED" != "$ACTUAL" ]; then
  printf 'Node.js download checksum verification failed. Nothing was installed.\n' >&2
  exit 1
fi

tar -xzf "$DOWNLOAD_DIR/$ARCHIVE" -C "$DOWNLOAD_DIR"
EXTRACTED="$DOWNLOAD_DIR/node-v$NODE_VERSION-$NODE_OS-$NODE_ARCH"
if [ ! -x "$EXTRACTED/bin/node" ]; then
  printf 'The downloaded Node.js archive had an unexpected layout.\n' >&2
  exit 1
fi

rm -rf "$RUNTIME_DIR/node"
if ! mv "$EXTRACTED" "$RUNTIME_DIR/node"; then
  printf 'Could not place the Node.js runtime inside the project.\n' >&2
  print_fix_ownership
  exit 1
fi
write_state local "$NODE_VERSION"

printf '\nInstalled project Node: %s\n' "$("$LOCAL_NODE" --version)"
printf 'No global packages, Homebrew packages, or system Node installation were changed.\n'
printf 'Next step: ./start.sh\n'
