#!/bin/bash
# Installs git hooks for this project.
# commit-msg always; pre-push only if the local kiro-team scripts exist (.kiro/ is not tracked).

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
HOOKS_DIR="$REPO_ROOT/.git/hooks"

echo "Installing git hooks..."

cp "$SCRIPT_DIR/commit-msg" "$HOOKS_DIR/commit-msg"
chmod +x "$HOOKS_DIR/commit-msg"
echo "✓ Installed commit-msg hook"

if [ -f "$REPO_ROOT/.kiro/scripts/pre-push" ]; then
    cp "$REPO_ROOT/.kiro/scripts/pre-push" "$HOOKS_DIR/pre-push"
    chmod +x "$HOOKS_DIR/pre-push"
    echo "✓ Installed pre-push hook"
fi

echo "Done."
