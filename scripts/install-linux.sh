#!/usr/bin/env bash
# Per-user Linux setup from a downloaded/cloned checkout. Never run with sudo.
set -euo pipefail
umask 077

repo_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
start_daemon=1
system_deps=1
for argument in "$@"; do
  case "$argument" in
    --no-start) start_daemon=0 ;;
    --no-system-deps) system_deps=0 ;;
    --help|-h)
      printf '%s\n' 'Usage: bash scripts/install-linux.sh [--no-start] [--no-system-deps]' \
        'Linux x86_64 + glibc; Google Chrome must already be installed.' \
        'Downloads pinned Bun if necessary, builds, migrates verified old host registration, and starts the daemon.' \
        'A verified existing daemon is stopped before installation; credentials and installed extension identity are retained.' \
        'Stale sockets are recovered; only verified fbterm listeners may receive TERM/KILL.' \
        'Missing curl/unzip can be installed with sudo apt-get on Debian/Ubuntu.'
      exit 0 ;;
    *) printf 'Unknown option: %s\n' "$argument" >&2; exit 1 ;;
  esac
done
fail() { printf 'Install failed: %s\n' "$*" >&2; exit 1; }
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || fail 'Only Linux x86_64 is supported.'
[[ $(id -u) != 0 ]] || fail 'Run as your desktop user, without sudo; only dependency installation may ask for sudo.'
[[ ${HOME:-} == /* && -d $HOME ]] || fail 'HOME must name an existing absolute directory.'
getconf GNU_LIBC_VERSION >/dev/null 2>&1 || fail 'A glibc distribution is required; Alpine/musl is not supported.'

missing=()
for dependency in curl unzip sha256sum; do
  command -v "$dependency" >/dev/null 2>&1 || missing+=("$dependency")
done
if (( ${#missing[@]} )); then
  (( system_deps )) || fail "Install prerequisites first: ${missing[*]} (Debian/Ubuntu: sudo apt-get install curl unzip ca-certificates coreutils)."
  command -v apt-get >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1 || \
    fail "Install prerequisites with your package manager, then rerun: ${missing[*]} and ca-certificates."
  printf '%s\n' 'Installing missing download tools with sudo apt-get (application files remain owned by your user).'
  sudo apt-get update
  sudo apt-get install --yes --no-install-recommends curl unzip ca-certificates coreutils
fi

bun_version=$(tr -d '\r\n' < "$repo_dir/.bun-version")
[[ $bun_version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Invalid pinned Bun version.'
checksum_file="$repo_dir/scripts/toolchains/bun-linux-x64-baseline-$bun_version.sha256"
[[ -f $checksum_file ]] || fail "No reviewed Linux Bun checksum for $bun_version."
cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/fbterm/toolchains/bun-$bun_version"
[[ $cache_dir == /* ]] || fail 'XDG_CACHE_HOME must be an absolute path when set.'
work_dir=''
cleanup() { if [[ -n $work_dir ]]; then rm -rf -- "$work_dir"; fi; }
trap cleanup EXIT

bun_executable=''
if command -v bun >/dev/null 2>&1 && [[ $(bun --version 2>/dev/null) == "$bun_version" ]]; then
  bun_executable=$(command -v bun)
elif [[ -x $cache_dir/bun && $("$cache_dir/bun" --version 2>/dev/null) == "$bun_version" ]]; then
  bun_executable="$cache_dir/bun"
else
  work_dir=$(mktemp -d)
  archive=bun-linux-x64-baseline.zip
  printf 'Downloading Bun %s (checksum pinned in this checkout)...\n' "$bun_version"
  curl --proto '=https' --tlsv1.2 --fail --location --show-error --silent --retry 2 \
    --connect-timeout 15 --max-time 180 \
    "https://github.com/oven-sh/bun/releases/download/bun-v$bun_version/$archive" \
    --output "$work_dir/$archive"
  (cd -- "$work_dir" && sha256sum --check "$checksum_file")
  unzip -q "$work_dir/$archive" 'bun-linux-x64-baseline/bun' -d "$work_dir"
  mkdir -p -- "$cache_dir"
  install -m 700 "$work_dir/bun-linux-x64-baseline/bun" "$cache_dir/bun"
  bun_executable="$cache_dir/bun"
fi
[[ $("$bun_executable" --version) == "$bun_version" ]] || fail 'Bun version verification failed.'
export PATH="$(dirname -- "$bun_executable"):$PATH"
cd -- "$repo_dir"

# Inspect without stopping/removing anything. Migrate a verified registration
# only after the new build succeeds, under the final installation lock.
printf '%s\n' 'Checking existing fbterm registration (read-only)...'
"$bun_executable" scripts/setup-linux.ts --check
"$bun_executable" install --frozen-lockfile
"$bun_executable" run build
if (( start_daemon )); then
  "$bun_executable" scripts/setup-linux.ts
else
  "$bun_executable" scripts/setup-linux.ts --no-start
fi
