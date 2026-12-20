#!/usr/bin/env sh
# One-line installer for Kiro Desk (Rust CLI and optional macOS desktop app).
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/luandnh/kiro-desk/main/scripts/install.sh | sh
#   curl -fsSL https://raw.githubusercontent.com/luandnh/kiro-desk/main/scripts/install.sh | sh -s -- --app
# Environment overrides:
#   KIRO_DESK_VERSION=v1.2.1       Install a specific release tag (default: latest)
#   KIRO_DESK_INSTALL_DIR=/path    CLI install directory (default: ~/.local/bin)
set -eu

REPO="luandnh/kiro-desk"
INSTALL_APP=0

for arg in "$@"; do
  case "$arg" in
    --app) INSTALL_APP=1 ;;
    -h|--help)
      cat <<'EOF'
Kiro Desk installer

Usage:
  install.sh [--app]

Options:
  --app    Also install Kiro Desk.app into /Applications (macOS only)

Environment variables:
  KIRO_DESK_VERSION      Release tag to install (e.g. v1.2.1; defaults to latest)
  KIRO_DESK_INSTALL_DIR  Destination directory for the kiro-desk CLI (default: ~/.local/bin)
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Error: required command '$1' not found." >&2
    exit 1
  fi
}

need_cmd curl
need_cmd tar

OS_RAW="$(uname -s)"
ARCH_RAW="$(uname -m)"

case "$OS_RAW" in
  Darwin) OS_TAG="macos" ;;
  Linux)  OS_TAG="linux" ;;
  *)
    echo "Error: unsupported OS '$OS_RAW'. Download installers from https://github.com/$REPO/releases" >&2
    exit 1
    ;;
esac

case "$ARCH_RAW" in
  arm64|aarch64) ARCH_TAG="arm64"; DMG_ARCH="aarch64" ;;
  x86_64|amd64)  ARCH_TAG="x64";   DMG_ARCH="x64" ;;
  *)
    echo "Error: unsupported architecture '$ARCH_RAW'." >&2
    exit 1
    ;;
esac

if [ -n "${KIRO_DESK_VERSION:-}" ]; then
  TAG="$KIRO_DESK_VERSION"
else
  TAG="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
    | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    | head -n 1)"
  if [ -z "$TAG" ]; then
    echo "Error: could not resolve latest release tag from GitHub." >&2
    exit 1
  fi
fi

VERSION="${TAG#v}"
TMP_DIR="$(mktemp -d)"
MOUNT_POINT=""

cleanup() {
  if [ -n "$MOUNT_POINT" ] && [ -d "$MOUNT_POINT" ]; then
    hdiutil detach "$MOUNT_POINT" -quiet >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

# 1. Install standalone Rust CLI binary
CLI_ARCHIVE="kiro-desk-${OS_TAG}-${ARCH_TAG}.tar.gz"
CLI_URL="https://github.com/$REPO/releases/download/${TAG}/${CLI_ARCHIVE}"
INSTALL_DIR="${KIRO_DESK_INSTALL_DIR:-$HOME/.local/bin}"

echo "Downloading Kiro Desk CLI ${TAG} (${OS_TAG}-${ARCH_TAG})..."
curl -fL --progress-bar "$CLI_URL" -o "$TMP_DIR/$CLI_ARCHIVE"
tar -xzf "$TMP_DIR/$CLI_ARCHIVE" -C "$TMP_DIR"

mkdir -p "$INSTALL_DIR"
install -m 0755 "$TMP_DIR/kiro-desk" "$INSTALL_DIR/kiro-desk"
echo "Installed kiro-desk CLI to $INSTALL_DIR/kiro-desk"

case ":${PATH:-}:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    echo ""
    echo "Add $INSTALL_DIR to your PATH to run 'kiro-desk' directly:"
    echo "  export PATH=\"$INSTALL_DIR:\$PATH\""
    ;;
esac

# 2. Optionally install macOS Desktop App (.dmg -> /Applications/Kiro Desk.app)
if [ "$INSTALL_APP" -eq 1 ]; then
  if [ "$OS_TAG" != "macos" ]; then
    echo "Note: --app auto-install is macOS-only. Download Linux installers (.deb/.AppImage) from:"
    echo "  https://github.com/$REPO/releases/tag/$TAG"
    exit 0
  fi

  DMG_NAME="Kiro.Desk_${VERSION}_${DMG_ARCH}.dmg"
  DMG_URL="https://github.com/$REPO/releases/download/${TAG}/${DMG_NAME}"
  DMG_PATH="$TMP_DIR/$DMG_NAME"

  echo "Downloading Kiro Desk.app ${TAG} (${DMG_ARCH})..."
  curl -fL --progress-bar "$DMG_URL" -o "$DMG_PATH"

  MOUNT_POINT="$TMP_DIR/mnt"
  mkdir -p "$MOUNT_POINT"
  hdiutil attach "$DMG_PATH" -mountpoint "$MOUNT_POINT" -nobrowse -quiet

  APP_DEST="/Applications/Kiro Desk.app"
  if [ ! -w "/Applications" ]; then
    mkdir -p "$HOME/Applications"
    APP_DEST="$HOME/Applications/Kiro Desk.app"
  fi

  rm -rf "$APP_DEST"
  cp -R "$MOUNT_POINT/Kiro Desk.app" "$APP_DEST"
  xattr -cr "$APP_DEST" >/dev/null 2>&1 || true
  echo "Installed Kiro Desk.app to $APP_DEST"
fi

echo ""
echo "Done! Run 'kiro-desk --help' or 'kiro-desk doctor' to get started."
