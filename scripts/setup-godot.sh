#!/usr/bin/env bash
# SPDX-License-Identifier: MIT OR Apache-2.0
# Copyright (c) 2026 Andrew Parker
#
# Idempotently install pinned headless Godot 4.8-stable and Web export templates
# for local contributor verification, cloud dev environments, and CI workflows.

set -euo pipefail

readonly GODOT_TAG="${GODOT_RELEASE_TAG:-4.8-stable}"
readonly GODOT_TPL_VERSION="4.8.stable"

readonly SHA512_LINUX_X86_64="3b56f9fe8f0ea24c9af9ed820d6f7897664aef4aa0fba5fa8cfc2ed6022782bba1a7a1ca69b940e680b0e942b3e154c651db1609c9eb9c96f31f2fad8352193b"
readonly SHA512_LINUX_ARM64="c137be7214ece88592209cb92d9b6e23c841941a2ddd919469232cff6acd284d9122cdec958bc791277da62b0520d828c370894601cbffc087054bcfa90a289c"
readonly SHA512_MACOS_ARM64="3df1db4f3b3ecfaf9d759166e3129881a3cf88e3c2ad9190cbd6d7831c42826aa13aa468e71d83c27368c6fabd0f5689b6902ce3ce350e60a04ac081ae8991b5"
readonly SHA512_MACOS_X86_64="17bfb243272f764d2b29e3748f102ea9a4115b8f2dd40d88b951415b996d158b70dd79f9df3236bab06084ae06123e5374b098a4f84e6b070904f17c9e9eb5f8"
readonly SHA512_TPZ="1a9f118018565249d83751c9278940b08c1c00bf5c02951a55741a122cefed497fe7178832ec3818b3887f7adab03b0e4f07b0526080325292d2a08679f7e307"

BIN_DIR="${GODOT_BIN_DIR:-$HOME/.local/bin}"
TEMPLATES_ROOT="${GODOT_TEMPLATES_ROOT:-}"
VERIFY=0
FORCE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --verify) VERIFY=1; shift ;;
    --force) FORCE=1; shift ;;
    --bin-dir) BIN_DIR="$2"; shift 2 ;;
    --templates-root) TEMPLATES_ROOT="$2"; shift 2 ;;
    -h|--help)
      echo "Usage: $(basename "$0") [--verify] [--force] [--bin-dir <dir>] [--templates-root <dir>]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

verify_sha512() {
  local file="$1"
  local expected="$2"
  if [[ -z "$expected" ]]; then
    return 0
  fi
  local actual=""
  if command -v sha512sum >/dev/null 2>&1; then
    actual="$(sha512sum "$file" | awk '{print tolower($1)}')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 512 "$file" | awk '{print tolower($1)}')"
  else
    echo "Neither sha512sum nor shasum found on PATH" >&2
    exit 1
  fi
  local expected_lc
  expected_lc="$(printf '%s' "$expected" | tr '[:upper:]' '[:lower:]')"
  if [[ "$actual" != "$expected_lc" ]]; then
    echo "SHA-512 mismatch for ${file}: expected ${expected}, got ${actual}" >&2
    exit 1
  fi
}

download_release_asset() {
  local asset="$1"
  local dest="$2"
  local primary="https://github.com/godotengine/godot/releases/download/${GODOT_TAG}/${asset}"
  local fallback="https://github.com/godotengine/godot-builds/releases/download/${GODOT_TAG}/${asset}"
  curl -fL --retry 3 --retry-delay 2 --connect-timeout 15 -o "$dest" "$primary" \
    || curl -fL --retry 3 --retry-delay 2 --connect-timeout 15 -o "$dest" "$fallback"
}

raw_os="$(uname -s)"
raw_arch="$(uname -m)"

case "$raw_os" in
  Linux) host_os="linux" ;;
  Darwin) host_os="macos" ;;
  *) echo "Unsupported OS: ${raw_os}" >&2; exit 1 ;;
esac

case "$raw_arch" in
  x86_64|amd64) host_arch="x86_64" ;;
  arm64|aarch64) host_arch="arm64" ;;
  *) echo "Unsupported CPU architecture: ${raw_arch}" >&2; exit 1 ;;
esac

if [[ -z "$TEMPLATES_ROOT" ]]; then
  if [[ "$host_os" == "macos" ]]; then
    TEMPLATES_ROOT="$HOME/Library/Application Support/Godot/export_templates"
  else
    TEMPLATES_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/godot/export_templates"
  fi
fi

mkdir -p "$BIN_DIR" "$TEMPLATES_ROOT"

asset_name=""
asset_sha512=""
if [[ "$GODOT_TAG" == "4.8-stable" ]]; then
  case "${host_os}-${host_arch}" in
    linux-x86_64) asset_name="Godot_v4.8-stable_linux.x86_64.zip"; asset_sha512="$SHA512_LINUX_X86_64" ;;
    linux-arm64) asset_name="Godot_v4.8-stable_linux.arm64.zip"; asset_sha512="$SHA512_LINUX_ARM64" ;;
    macos-arm64) asset_name="Godot_v4.8-stable_macos.arm64.zip"; asset_sha512="$SHA512_MACOS_ARM64" ;;
    macos-x86_64) asset_name="Godot_v4.8-stable_macos.x86_64.zip"; asset_sha512="$SHA512_MACOS_X86_64" ;;
  esac
else
  case "${host_os}-${host_arch}" in
    linux-x86_64) asset_name="Godot_v${GODOT_TAG}_linux.x86_64.zip" ;;
    linux-arm64) asset_name="Godot_v${GODOT_TAG}_linux.arm64.zip" ;;
    macos-arm64) asset_name="Godot_v${GODOT_TAG}_macos.arm64.zip" ;;
    macos-x86_64) asset_name="Godot_v${GODOT_TAG}_macos.x86_64.zip" ;;
  esac
fi

need_godot=1
if [[ "$FORCE" -eq 0 && -x "$BIN_DIR/godot" ]]; then
  if "$BIN_DIR/godot" --headless --version 2>/dev/null | grep -q "^${GODOT_TPL_VERSION}\\."; then
    need_godot=0
  fi
fi

tmp_dir="$(mktemp -d)"
trap 'rm -rf -- "$tmp_dir"' EXIT

if [[ "$need_godot" -eq 1 ]]; then
  echo "Downloading ${asset_name}..."
  download_release_asset "$asset_name" "$tmp_dir/$asset_name"
  verify_sha512 "$tmp_dir/$asset_name" "$asset_sha512"

  if [[ "$host_os" == "linux" ]]; then
    unzip -q -o "$tmp_dir/$asset_name" -d "$tmp_dir/extract"
    mv "$tmp_dir/extract/Godot_v${GODOT_TAG}_linux.${host_arch}" "$BIN_DIR/godot"
    chmod +x "$BIN_DIR/godot"
    ln -sf godot "$BIN_DIR/godot4"
  else
    app_parent="${XDG_DATA_HOME:-$HOME/Library/Application Support}/sceneshard/godot/${GODOT_TAG}"
    rm -rf "$app_parent"
    mkdir -p "$app_parent"
    unzip -q -o "$tmp_dir/$asset_name" -d "$app_parent"
    chmod +x "$app_parent/Godot.app/Contents/MacOS/Godot"
    ln -sf "$app_parent/Godot.app/Contents/MacOS/Godot" "$BIN_DIR/godot"
    ln -sf "$app_parent/Godot.app/Contents/MacOS/Godot" "$BIN_DIR/godot4"
  fi
fi

target_tpl_dir="$TEMPLATES_ROOT/$GODOT_TPL_VERSION"
if [[ "$FORCE" -eq 1 || ! -s "$target_tpl_dir/web_nothreads_release.zip" || ! -s "$target_tpl_dir/web_release.zip" ]]; then
  tpz_asset="Godot_v${GODOT_TAG}_export_templates.tpz"
  echo "Downloading ${tpz_asset}..."
  download_release_asset "$tpz_asset" "$tmp_dir/$tpz_asset"
  if [[ "$GODOT_TAG" == "4.8-stable" ]]; then
    verify_sha512 "$tmp_dir/$tpz_asset" "$SHA512_TPZ"
  fi
  unzip -q -o -j "$tmp_dir/$tpz_asset" "templates/version.txt" -d "$tmp_dir/tpl-ver"
  tpl_ver="$(tr -d '\r\n' < "$tmp_dir/tpl-ver/version.txt")"
  target_tpl_dir="$TEMPLATES_ROOT/$tpl_ver"
  mkdir -p "$target_tpl_dir"
  unzip -q -o -j "$tmp_dir/$tpz_asset" \
    "templates/version.txt" \
    "templates/web_nothreads_release.zip" \
    "templates/web_nothreads_debug.zip" \
    "templates/web_release.zip" \
    "templates/web_debug.zip" \
    -d "$target_tpl_dir"
fi

if [[ -n "${GITHUB_PATH:-}" ]]; then
  echo "$BIN_DIR" >> "$GITHUB_PATH"
elif [[ "$host_os" == "linux" && "$BIN_DIR" == "$HOME/.local/bin" ]]; then
  if [[ -w /usr/local/bin ]]; then
    ln -sf "$BIN_DIR/godot" /usr/local/bin/godot
    ln -sf "$BIN_DIR/godot" /usr/local/bin/godot4
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    sudo ln -sf "$BIN_DIR/godot" /usr/local/bin/godot
    sudo ln -sf "$BIN_DIR/godot" /usr/local/bin/godot4
  fi
  for rc in "$HOME/.bashrc" "$HOME/.profile"; do
    grep -qxF 'export PATH="$HOME/.local/bin:$PATH"' "$rc" 2>/dev/null \
      || echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$rc"
  done
fi

if [[ "$VERIFY" -eq 1 ]]; then
  godot_ver="$("$BIN_DIR/godot" --headless --version)"
  echo "Verified Godot binary: ${godot_ver}"
  case "$godot_ver" in
    "${GODOT_TPL_VERSION}".*) ;;
    *)
      echo "Expected Godot ${GODOT_TPL_VERSION}.*, got ${godot_ver}" >&2
      exit 1
      ;;
  esac
  for tpl in version.txt web_nothreads_release.zip web_nothreads_debug.zip web_release.zip web_debug.zip; do
    if [[ ! -s "$target_tpl_dir/$tpl" ]]; then
      echo "Missing or empty export template: $target_tpl_dir/$tpl" >&2
      exit 1
    fi
  done
  echo "Verified Web export templates in ${target_tpl_dir}"
fi
