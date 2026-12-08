#!/usr/bin/env bash
# The in-app help: packages the user guide in docs/ into static pages with OpenD, which the
# server serves at /help to signed-in users (HELP_SITE_DIR). See docs/SETUP.md, "In-app help".
#
#   scripts/help-site.sh install      fetch and build OpenD, pinned to OPEND_REF, into OPEND_DIR
#   scripts/help-site.sh build OUT    validate docs/ (no errors, no warnings) and package it into OUT
#
# OPEND_DIR defaults to .cache/opend; bump OPEND_REF to pick up a newer OpenD. Needs git,
# Node 22.12+ and corepack. `build` runs `install` first when OpenD isn't built yet.
set -euo pipefail

OPEND_REPO="${OPEND_REPO:-https://github.com/desktopmachineshop/OpenD.git}"
OPEND_REF="${OPEND_REF:-8846a4ce6fce990957575f1e2f1bde5dafed94a2}"
root="$(cd "$(dirname "$0")/.." && pwd)"
dir="${OPEND_DIR:-$root/.cache/opend}"
docs="${DOCS:-$root/docs}"

install() {
  [ -f "$dir/.built-$OPEND_REF" ] && return
  rm -rf "$dir"
  git init -q "$dir"
  git -C "$dir" fetch -q --depth=1 "$OPEND_REPO" "$OPEND_REF"
  git -C "$dir" checkout -q FETCH_HEAD
  (cd "$dir" && corepack pnpm install --frozen-lockfile --silent && corepack pnpm exec tsc -b)
  touch "$dir/.built-$OPEND_REF"
}

build() {
  local out="${1:?usage: scripts/help-site.sh build OUT}"
  install
  local opend=(node "$dir/packages/cli/dist/bin.js")
  "${opend[@]}" validate "$docs" --strict
  # The guide has no conditions: everyone reads the same pages, for the project's release.
  local release
  release="$(sed -n "s/^release: *['\"]\{0,1\}\([^'\"]*\).*/\1/p" "$docs/opend.config.yaml")"
  rm -rf "$out"
  "${opend[@]}" package "$docs" --version "$release" --out "$out"
}

case "${1:-}" in
  install) install ;;
  build) build "${2:-}" ;;
  *) echo "usage: scripts/help-site.sh install | build OUT" >&2; exit 2 ;;
esac
