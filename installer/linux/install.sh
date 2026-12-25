#!/usr/bin/env bash
# Arcode Linux installer.
#
# Installs a staged portable tree (the same layout scripts/build-linux.sh
# produces) into a prefix, wires the launcher, icons, desktop entry and
# AppStream metadata. No root required for the default user-local prefix.
#
#   ./installer/linux/install.sh                  # ~/.local, from build/linux/arcode
#   ./installer/linux/install.sh --from app       # install an existing tree
#   ./installer/linux/install.sh --system         # /usr/local (needs root)
#   ./installer/linux/install.sh --no-desktop     # CLI only, no menu entry
#   ./installer/linux/install.sh --uninstall
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd -- "$here/../.." && pwd)

prefix=${PREFIX:-$HOME/.local}
source_dir=
desktop=1
dry_run=0
mode=install

while [ $# -gt 0 ]; do
    case $1 in
        --prefix) prefix=${2:?--prefix needs a path}; shift 2 ;;
        --from) source_dir=${2:?--from needs a path}; shift 2 ;;
        --system) prefix=/usr/local; shift ;;
        --no-desktop) desktop=0; shift ;;
        --dry-run) dry_run=1; shift ;;
        --uninstall) mode=uninstall; shift ;;
        -h|--help)
            sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *) printf 'install.sh: unknown argument: %s\n' "$1" >&2; exit 2 ;;
    esac
done

app_target=$prefix/lib/arcode
bin_target=$prefix/bin/arcode
share=$prefix/share

run() {
    if [ "$dry_run" -eq 1 ]; then
        printf '  would: %s\n' "$*"
    else
        "$@"
    fi
}

remove_paths() {
    run rm -f -- "$bin_target" \
                 "$share/applications/ai.arcode.desktop" \
                 "$share/metainfo/ai.arcode.desktop.metainfo.xml"
    for size in 32 64 128 256; do
        run rm -f -- "$share/icons/hicolor/${size}x${size}/apps/ai.arcode.desktop.png"
    done
    run rm -rf -- "$app_target"
    if command -v update-desktop-database >/dev/null 2>&1 && [ "$dry_run" -eq 0 ]; then
        update-desktop-database "$share/applications" >/dev/null 2>&1 || true
    fi
    if command -v gtk-update-icon-cache >/dev/null 2>&1 && [ "$dry_run" -eq 0 ]; then
        gtk-update-icon-cache -q -t -f "$share/icons/hicolor" >/dev/null 2>&1 || true
    fi
}

if [ "$mode" = uninstall ]; then
    printf 'Removing Arcode from %s\n' "$prefix"
    remove_paths
    printf '\nDone. User state stays in %s unless you delete it.\n' "${XDG_CONFIG_HOME:-$HOME/.config}/arcode-electron"
    exit 0
fi

# --- locate the staged tree --------------------------------------------------
if [ -z "$source_dir" ]; then
    for candidate in "$repo/build/linux/arcode" "$repo/app"; do
        if [ -f "$candidate/desktop-pkg/package.json" ]; then
            source_dir=$candidate
            break
        fi
    done
fi
if [ -z "$source_dir" ] || [ ! -f "$source_dir/desktop-pkg/package.json" ]; then
    printf 'install.sh: no staged tree found.\n' >&2
    printf 'install.sh: run scripts/build-linux.sh first, or pass --from <dir>\n' >&2
    exit 1
fi
if [ ! -x "$source_dir/electron/electron" ]; then
    printf 'install.sh: %s/electron/electron is missing or not executable\n' "$source_dir" >&2
    printf 'install.sh: stage the Linux Electron runtime before installing\n' >&2
    exit 1
fi
if [ ! -f "$source_dir/arcode" ]; then
    printf 'install.sh: %s/arcode is missing\n' "$source_dir" >&2
    printf 'install.sh: stage the Linux launcher before installing\n' >&2
    exit 1
fi

resolve_path() {
    local p=$1
    local suffix=
    local base parent
    while [ ! -d "$p" ]; do
        base=$(basename -- "$p")
        suffix="/$base$suffix"
        parent=$(dirname -- "$p")
        [ "$parent" = "$p" ] && break
        p=$parent
    done
    if [ -d "$p" ]; then
        p=$(cd -- "$p" && pwd -P)
        if [ "$p" = / ]; then
            printf '/%s\n' "${suffix#/}"
        else
            printf '%s%s\n' "$p" "$suffix"
        fi
    else
        printf '%s%s\n' "$p" "$suffix"
    fi
}

source_dir=$(cd -- "$source_dir" && pwd -P)
resolved_target=$(resolve_path "$app_target")
case "$source_dir" in
    "$resolved_target"|"$resolved_target"/*)
        printf 'install.sh: source directory (%s) cannot equal or be inside target (%s)\n' "$source_dir" "$resolved_target" >&2
        exit 1
        ;;
esac

printf 'Installing Arcode\n'
printf '  from:   %s\n' "$source_dir"
printf '  prefix: %s\n' "$prefix"

check_dir=$app_target
while [ ! -e "$check_dir" ]; do
    parent=$(dirname -- "$check_dir")
    [ "$parent" = "$check_dir" ] && break
    check_dir=$parent
done
if [ "$(id -u)" -ne 0 ] && [ "$dry_run" -eq 0 ] && [ ! -w "$check_dir" ]; then
    printf 'install.sh: %s is not writable as uid %s. Re-run with sudo, or pass a writable --prefix.\n' "$check_dir" "$(id -u)" >&2
    exit 1
fi

# --- copy the runtime --------------------------------------------------------
run mkdir -p -- "$prefix/bin" "$app_target"
if [ "$dry_run" -eq 0 ]; then
    # Replace stale files without deleting user data held outside the tree.
    find "$app_target" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
fi
run cp -a -- "$source_dir/." "$app_target/"
run chmod 755 -- "$app_target/electron/electron" "$app_target/arcode"

# --- engine binary -----------------------------------------------------------
# The shell needs <app>/resources/opencode-cli or every session dies with
# ENOENT. Resolve it at install time so the first launch works.
if [ -x "$app_target/desktop-pkg/resources/opencode-cli" ]; then
    printf '  engine: present\n'
elif [ "$dry_run" -eq 1 ]; then
    printf '  would resolve the engine binary into %s\n' "$app_target/desktop-pkg/resources"
elif command -v node >/dev/null 2>&1; then
    if ! node "$repo/scripts/fetch-engine.mjs" --target "$app_target/desktop-pkg/resources"; then
        printf 'install.sh: engine fetch failed; aborting install.\n' >&2
        printf 'install.sh: retry with network access, or place a Linux CLI build in vendor/\n' >&2
        exit 1
    fi
else
    path_engine=$(command -v opencode 2>/dev/null || true)
    if [ -n "$path_engine" ] && [ -x "$path_engine" ]; then
        engine_dst=$app_target/desktop-pkg/resources/opencode-cli
        mkdir -p -- "$(dirname -- "$engine_dst")"
        install -m 755 -- "$path_engine" "$engine_dst"
        engine_ver=$("$engine_dst" --version 2>/dev/null | head -n 1 | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' || true)
        [ -n "$engine_ver" ] || engine_ver=unknown
        printf '%s\n' "$engine_ver" > "$engine_dst.version"
        if command -v sha256sum >/dev/null 2>&1; then
            sha256sum "$engine_dst" | awk '{print $1}' > "$engine_dst.hash"
        elif command -v shasum >/dev/null 2>&1; then
            shasum -a 256 "$engine_dst" | awk '{print $1}' > "$engine_dst.hash"
        fi
        printf '  engine: copied from %s (%s)\n' "$path_engine" "$engine_ver"
    else
        printf 'install.sh: node and an opencode CLI on PATH are both absent; engine not staged\n' >&2
    fi
fi

# --- launcher ----------------------------------------------------------------
run ln -sfn -- "../lib/arcode/arcode" "$bin_target"

if [ "$desktop" -eq 1 ]; then
    run mkdir -p -- "$share/applications" "$share/metainfo" \
                     "$share/icons/hicolor/32x32/apps" \
                     "$share/icons/hicolor/64x64/apps" \
                     "$share/icons/hicolor/128x128/apps" \
                     "$share/icons/hicolor/256x256/apps"
    run install -m 644 -- "$here/ai.arcode.desktop" "$share/applications/ai.arcode.desktop"
    run install -m 644 -- "$here/ai.arcode.desktop.metainfo.xml" \
        "$share/metainfo/ai.arcode.desktop.metainfo.xml"

    icons=$app_target/desktop-pkg/resources/icons
    [ -f "$icons/32x32.png" ]  && run install -m 644 -- "$icons/32x32.png"  "$share/icons/hicolor/32x32/apps/ai.arcode.desktop.png"
    [ -f "$icons/64x64.png" ]  && run install -m 644 -- "$icons/64x64.png"  "$share/icons/hicolor/64x64/apps/ai.arcode.desktop.png"
    [ -f "$icons/128x128.png" ] && run install -m 644 -- "$icons/128x128.png" "$share/icons/hicolor/128x128/apps/ai.arcode.desktop.png"
    if [ -f "$icons/128x128@2x.png" ]; then
        run install -m 644 -- "$icons/128x128@2x.png" "$share/icons/hicolor/256x256/apps/ai.arcode.desktop.png"
    fi

    if [ "$dry_run" -eq 0 ]; then
        command -v update-desktop-database >/dev/null 2>&1 && \
            update-desktop-database "$share/applications" >/dev/null 2>&1 || true
        command -v gtk-update-icon-cache >/dev/null 2>&1 && \
            gtk-update-icon-cache -q -t -f "$share/icons/hicolor" >/dev/null 2>&1 || true
    fi
fi

printf '\nInstalled. Launch with: %s\n' "$bin_target"
case ":$PATH:" in
    *":$prefix/bin:"*) ;;
    *) printf 'Add %s/bin to PATH to run "arcode" from a shell.\n' "$prefix" ;;
esac
