#!/usr/bin/env bash
# Arcode Linux build.
#
# Stages src/desktop into a self-contained portable tree, drops in the Linux
# Electron runtime, applies the open-source patch, and verifies the result.
# Output is the same layout the Windows build ships, so the launcher, docs and
# install script all describe one shape:
#
#   <out>/arcode            launcher (POSIX sh)
#   <out>/electron/         Electron runtime
#   <out>/desktop-pkg/      Electron app root
#   <out>/VERSION           version string
#
# Usage:
#   scripts/build-linux.sh                       # host arch, full build
#   scripts/build-linux.sh --arch arm64
#   scripts/build-linux.sh --skip-electron       # source-only staging
#   scripts/build-linux.sh --out build/linux/arcode
#
# Environment:
#   ARCODE_ELECTRON_CACHE   directory holding electron-v<ver>-linux-<arch>.zip
#   ARCODE_ELECTRON_MIRROR  base URL for the release download
#   ARCODE_SKIP_DOWNLOAD=1  fail instead of downloading Electron
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd -- "$repo"

arch=$(uname -m)
case $arch in
    x86_64|amd64) arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) printf 'build-linux: unsupported architecture: %s\n' "$arch" >&2; exit 1 ;;
esac

out=$repo/build/linux/arcode
electron_version=
skip_electron=0
skip_deps=0
skip_helpers=0
skip_patch=0
skip_verify=0
skip_engine=0
engine_version=
engine_from=
engine_source=

while [ $# -gt 0 ]; do
    case $1 in
        --arch) arch=${2:?--arch needs x64 or arm64}; shift 2 ;;
        --out) out=${2:?--out needs a path}; shift 2 ;;
        --electron-version) electron_version=${2:?--electron-version needs a value}; shift 2 ;;
        --skip-electron) skip_electron=1; shift ;;
        --skip-deps) skip_deps=1; shift ;;
        --skip-helpers) skip_helpers=1; shift ;;
        --skip-patch) skip_patch=1; shift ;;
        --skip-verify) skip_verify=1; shift ;;
        --skip-engine) skip_engine=1; shift ;;
        --engine-version) engine_version=${2:?--engine-version needs a value}; shift 2 ;;
        --engine-from) engine_from=${2:?--engine-from needs a path}; shift 2 ;;
        --engine-source) engine_source=${2:?--engine-source needs a value}; shift 2 ;;
        -h|--help) sed -n '2,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) printf 'build-linux: unknown argument: %s\n' "$1" >&2; exit 2 ;;
    esac
done

case $arch in
    x64|arm64) ;;
    *) printf 'build-linux: --arch must be x64 or arm64\n' >&2; exit 2 ;;
esac

step() { printf '\n[%s] %s\n' "$1" "$2"; }
die() { printf 'build-linux: %s\n' "$*" >&2; exit 1; }

# --- toolchain ---------------------------------------------------------------
command -v node >/dev/null 2>&1 || die 'node not found (need Node.js 22 or newer)'
node_major=$(node -p 'process.versions.node.split(".")[0]')
[ "$node_major" -ge 22 ] || die "node $node_major is too old (need 22 or newer)"
command -v tar >/dev/null 2>&1 || die 'tar not found'

src=$repo/src/desktop
[ -f "$src/out/main/index.js" ] || die "source bundle missing: $src/out/main/index.js"
[ -f "$src/package.json" ] || die "source manifest missing: $src/package.json"

if [ -z "$electron_version" ]; then
    if [ -f "$repo/app/electron/version" ]; then
        electron_version=$(tr -d '[:space:]' < "$repo/app/electron/version")
    elif [ -f "$repo/vendor/electron.version" ]; then
        electron_version=$(tr -d '[:space:]' < "$repo/vendor/electron.version")
    else
        electron_version=44.9.1
    fi
fi

app_version=$(node -p "require('./src/desktop/package.json').version" 2>/dev/null || echo 0.0.0)
printf 'Arcode Linux build\n  arch:     %s\n  electron: %s\n  app:      %s\n  out:      %s\n' \
    "$arch" "$electron_version" "$app_version" "$out"

# --- 1. stage the app --------------------------------------------------------
step 1/6 'Staging src/desktop -> desktop-pkg'
mkdir -p -- "$out/desktop-pkg"
if [ "$(ls -A "$out/desktop-pkg" 2>/dev/null | wc -l)" -gt 0 ]; then
    # Keep a previously installed node_modules; drop everything else.
    find "$out/desktop-pkg" -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf -- {} +
fi
( cd -- "$src" && tar -cf - \
    --exclude=node_modules \
    --exclude='opencode-cli.exe' \
    --exclude='opencode-cli.exe.hash' \
    --exclude='opencode-cli.exe.version' \
    . ) | ( cd -- "$out/desktop-pkg" && tar -xf - )
printf '  staged %s files\n' "$(find "$out/desktop-pkg" -type f | wc -l)"

# --- 2. Electron runtime -----------------------------------------------------
step 2/6 "Electron runtime ($arch)"
electron_bin=$out/electron/electron
if [ -x "$electron_bin" ] && [ "$skip_electron" -eq 0 ]; then
    printf '  present: %s\n' "$(cat "$out/electron/version" 2>/dev/null || echo unknown)"
elif [ "$skip_electron" -eq 1 ]; then
    printf '  skipped (--skip-electron)\n'
else
    zip_name=electron-v${electron_version}-linux-${arch}.zip
    cache=${ARCODE_ELECTRON_CACHE:-$repo/vendor/electron}
    zip=$cache/$zip_name
    mkdir -p -- "$cache"
    if [ ! -f "$zip" ]; then
        if [ "${ARCODE_SKIP_DOWNLOAD:-0}" = "1" ]; then
            die "Electron archive not cached: $zip"
        fi
        mirror=${ARCODE_ELECTRON_MIRROR:-https://github.com/electron/electron/releases/download}
        url=$mirror/v$electron_version/$zip_name
        command -v curl >/dev/null 2>&1 || die 'curl not found (needed to fetch Electron)'
        printf '  downloading %s\n' "$url"
        curl -fL --retry 3 --retry-delay 2 -o "$zip.part" "$url"
        mv -- "$zip.part" "$zip"
    fi
    rm -rf -- "$out/electron"
    mkdir -p -- "$out/electron"
    if command -v unzip >/dev/null 2>&1; then
        unzip -q -o "$zip" -d "$out/electron"
    elif command -v python3 >/dev/null 2>&1; then
        python3 -c 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$zip" "$out/electron"
    else
        die 'need unzip or python3 to extract the Electron archive'
    fi
    chmod 755 -- "$out/electron/electron"
    [ -f "$out/electron/chrome-sandbox" ] && chmod 4755 -- "$out/electron/chrome-sandbox" || true
    printf '%s\n' "$electron_version" > "$out/electron/version"
    printf '  unpacked Electron %s\n' "$electron_version"
fi

# --- 3. runtime dependencies -------------------------------------------------
step 3/6 'Runtime dependencies'
if [ "$skip_deps" -eq 1 ]; then
    printf '  skipped (--skip-deps)\n'
elif [ -d "$out/desktop-pkg/node_modules" ]; then
    printf '  present: desktop-pkg/node_modules\n'
else
    command -v npm >/dev/null 2>&1 || die 'npm not found (needed for runtime dependencies)'
    printf '  installing production dependencies (node-pty builds from source)\n'
    ( cd -- "$out/desktop-pkg" && npm install --omit=dev --no-audit --no-fund --loglevel=error )
fi

# --- 3b. helper binaries ------------------------------------------------------
# wireproxy and curl-impersonate are optional: the bridge also accepts them
# from PATH. Tor has no static Linux build, so it stays a distro package:
# the .deb recommends tor and the launcher offers to install it when missing.
if [ "$skip_helpers" -eq 1 ]; then
    printf '\n[3b] Helper binaries skipped (--skip-helpers)\n'
else
    printf '\n[3b] Helper binaries (wireproxy, curl-impersonate)\n'
    if ! node scripts/fetch-deps.mjs --target "$out" --arch "$arch"; then
        printf '  helpers not fetched (network?); the bridge falls back to PATH\n'
    fi
fi

# --- 4. engine binary + launcher --------------------------------------------
step 4/6 'Engine binary and launcher'
if [ "$skip_engine" -eq 1 ]; then
    printf '  skipped (--skip-engine)\n'
else
    # The shell spawns desktop-pkg/resources/opencode-cli and dies with ENOENT
    # when it is absent, so resolving it is part of a correct build, not an
    # optional extra.
    engine_args=(--target "$out/desktop-pkg/resources" --arch "$arch")
    # Linux releases default to the verified official v2.6.7 engine. An explicit
    # --engine-from/source/version still overrides this pin.
    if [ -z "$engine_from" ] && [ -z "$engine_source" ] && [ -z "$engine_version" ]; then
        engine_source=github
        engine_version=2.6.7
    fi
    [ -n "$engine_version" ] && engine_args+=(--version "$engine_version")
    [ -n "$engine_from" ] && engine_args+=(--from "$engine_from")
    [ -n "$engine_source" ] && engine_args+=(--source "$engine_source")
    if ! node scripts/fetch-engine.mjs "${engine_args[@]}"; then
        die 'engine binary not resolved; the app would crash with ENOENT.
  fix one of:
    - run with network access so the pinned official GitHub release resolves
    - place a Linux build at vendor/opencode-cli-linux-'"$arch"'
    - pass --engine-from /path/to/opencode
    - pass --skip-engine to build without it (the app will not start sessions)'
    fi
fi

install -m 755 -- "$repo/launcher/linux/arcode" "$out/arcode"
install -m 644 -- "$repo/launcher/linux/tor-install.cjs" "$out/tor-install.cjs"
rm -rf -- "$out/tor-prompt"
mkdir -p -- "$out/tor-prompt"
install -m 644 -- "$repo/launcher/linux/tor-prompt/package.json" \
    "$repo/launcher/linux/tor-prompt/main.cjs" "$out/tor-prompt/"
printf '%s\n' "$app_version" > "$out/VERSION"
printf '  launcher: %s\n' "$out/arcode"

# --- 5. Arcode default app ---------------------------------------------------
step 5/7 'Installing Arcode default app'
node scripts/make-default-app.mjs --tree "$out"

# --- 6. open-source patch ----------------------------------------------------
step 6/7 'Applying open-source patch'
if [ "$skip_patch" -eq 1 ]; then
    printf '  skipped (--skip-patch)\n'
else
    node scripts/apply-opensource-patch.mjs "$out"
fi

# --- 7. verify ---------------------------------------------------------------
step 7/7 'Verifying tree'
if [ "$skip_verify" -eq 1 ]; then
    printf '  skipped (--skip-verify)\n'
else
    bash scripts/verify-linux.sh --root "$repo" --app "$out"
fi

printf '\nBUILD: DONE\n'
printf '  run:      %s\n' "$out/arcode"
printf '  install:  installer/linux/install.sh --from %s\n' "$out"
printf '  package:  scripts/package-release-linux.sh --arch %s\n' "$arch"
