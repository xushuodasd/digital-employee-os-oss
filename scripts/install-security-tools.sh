#!/usr/bin/env bash
# Install pinned supply-chain scanners into .tools/security (gitignored).
# Downloads are checksum-verified against the release checksums.txt files.
# Set SECURITY_DOWNLOAD_PROXY=https://gh-proxy.com if GitHub is slow.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS_DIR="${SECURITY_TOOLS_DIR:-$ROOT/.tools/security}"
CACHE_DIR="$TOOLS_DIR/.cache"
GITLEAKS_VERSION="${GITLEAKS_VERSION:-8.30.1}"
TRIVY_VERSION="${TRIVY_VERSION:-0.76.2}"
PROXY="${SECURITY_DOWNLOAD_PROXY:-}"

mkdir -p "$TOOLS_DIR" "$CACHE_DIR"

os="$(uname -s)"
arch="$(uname -m)"
case "$os" in
  Darwin)
    gl_os="darwin"
    trivy_os="macOS"
    ;;
  Linux)
    gl_os="linux"
    trivy_os="Linux"
    ;;
  *)
    echo "unsupported OS for security tools: $os" >&2
    exit 1
    ;;
esac
case "$arch" in
  arm64 | aarch64)
    gl_arch="arm64"
    trivy_arch="ARM64"
    ;;
  x86_64 | amd64)
    gl_arch="x64"
    trivy_arch="64bit"
    ;;
  *)
    echo "unsupported CPU architecture for security tools: $arch" >&2
    exit 1
    ;;
esac

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

fetch() {
  local url="$1"
  local output="$2"
  if [ -n "$PROXY" ]; then
    url="${PROXY%/}/$url"
  fi
  curl -fL --http1.1 --retry 3 --connect-timeout 15 --max-time 600 -o "$output" "$url"
}

verify() {
  local asset="$1"
  local checksums="$2"
  local expected
  expected="$(awk -v a="$asset" '$2 == a || $2 == "*" a {print $1; exit}' "$checksums")"
  if [ -z "$expected" ]; then
    echo "checksum entry not found for $asset" >&2
    exit 1
  fi
  local actual
  actual="$(sha256_file "$CACHE_DIR/$asset")"
  if [ "$actual" != "$expected" ]; then
    echo "checksum mismatch for $asset: got $actual want $expected" >&2
    exit 1
  fi
}

install_tool() {
  local name="$1"
  local asset="$2"
  local base_url="$3"
  local checksums_url="$4"
  local checksums_file="$CACHE_DIR/$name-checksums.txt"

  if [ -x "$TOOLS_DIR/$name" ]; then
    case "$name" in
      gitleaks)
        if [ "$("$TOOLS_DIR/gitleaks" version 2>/dev/null || true)" = "$GITLEAKS_VERSION" ]; then
          return
        fi
        ;;
      trivy)
        if "$TOOLS_DIR/trivy" --version 2>/dev/null | grep -Fq "Version: $TRIVY_VERSION"; then
          return
        fi
        ;;
    esac
  fi

  if [ ! -f "$CACHE_DIR/$asset" ]; then
    echo "downloading $asset"
    fetch "$base_url/$asset" "$CACHE_DIR/$asset.tmp"
    mv "$CACHE_DIR/$asset.tmp" "$CACHE_DIR/$asset"
  fi
  if [ ! -f "$checksums_file" ]; then
    fetch "$checksums_url" "$checksums_file.tmp"
    mv "$checksums_file.tmp" "$checksums_file"
  fi
  verify "$asset" "$checksums_file"
  tar -xzf "$CACHE_DIR/$asset" -C "$TOOLS_DIR" "$name"
  chmod +x "$TOOLS_DIR/$name"
}

gl_asset="gitleaks_${GITLEAKS_VERSION}_${gl_os}_${gl_arch}.tar.gz"
gl_base="https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}"
install_tool gitleaks "$gl_asset" "$gl_base" "$gl_base/gitleaks_${GITLEAKS_VERSION}_checksums.txt"

trivy_asset="trivy_${TRIVY_VERSION}_${trivy_os}-${trivy_arch}.tar.gz"
trivy_base="https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}"
install_tool trivy "$trivy_asset" "$trivy_base" "$trivy_base/trivy_${TRIVY_VERSION}_checksums.txt"

echo "ok security tools: gitleaks $GITLEAKS_VERSION, trivy $TRIVY_VERSION ($TOOLS_DIR)"
