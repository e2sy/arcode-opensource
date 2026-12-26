#!/usr/bin/env bash
# Packages a staged Linux tree into release artifacts and refreshes checksums.
#
#   scripts/package-release-linux.sh                 # tar.gz for the host arch
#   scripts/package-release-linux.sh --arch arm64
#   scripts/package-release-linux.sh --app build/linux/arcode --deb --appimage
#
# Output (release/):
#   arcode-opensource-<version>-linux-<arch>.tar.gz
#   arcode-opensource-<version>-linux-<arch>.deb        (with --deb)
#   arcode-opensource-<version>-linux-<arch>.AppImage   (with --appimage)
#   SHA256SUMS.txt                                       (merged, sorted)
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd -- "$repo"

arch=$(uname -m)
case $arch in
    x86_64|amd64) arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
esac
app=$repo/build/linux/arcode
want_deb=0
want_appimage=0

while [ $# -gt 0 ]; do
    case $1 in
        --arch) arch=${2:?--arch needs x64 or arm64}; shift 2 ;;
        --app) app=${2:?--app needs a path}; shift 2 ;;
        --deb) want_deb=1; shift ;;
        --appimage) want_appimage=1; shift ;;
        -h|--help) sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) printf 'package-release-linux: unknown argument: %s\n' "$1" >&2; exit 2 ;;
    esac
done

die() { printf 'package-release-linux: %s\n' "$*" >&2; exit 1; }

deb_stage=
cleanup() {
    if [ -n "${deb_stage:-}" ] && [ -d "$deb_stage" ]; then
        rm -rf -- "$deb_stage"
    fi
}
trap cleanup EXIT

[ -x "$app/arcode" ] || die "launcher missing: $app/arcode (run scripts/build-linux.sh)"
[ -f "$app/desktop-pkg/package.json" ] || die "app tree missing: $app/desktop-pkg"

version=$(tr -d '[:space:]' < "$app/VERSION" 2>/dev/null || true)
[ -n "$version" ] || version=$(node -p "require('./src/desktop/package.json').version")
release=$repo/release
mkdir -p -- "$release"

base=arcode-opensource-$version-linux-$arch
tarball=$release/$base.tar.gz

# --- tar.gz ------------------------------------------------------------------
printf 'Archiving %s -> %s\n' "$app" "$tarball"
rm -f -- "$tarball"
tar -C "$app" -czf "$tarball" \
    --owner=0 --group=0 --numeric-owner \
    .
printf '  %s\n' "$(du -h -- "$tarball" | cut -f1)"

artifacts=("$tarball")

# --- .deb --------------------------------------------------------------------
if [ "$want_deb" -eq 1 ]; then
    command -v dpkg-deb >/dev/null 2>&1 || die 'dpkg-deb not found (install dpkg-dev)'
    deb_stage=$(mktemp -d "${TMPDIR:-/tmp}/arcode-deb-stage.XXXXXX")
    root=$deb_stage/arcode
    mkdir -p -- "$root/DEBIAN" "$root/opt/arcode" "$root/usr/bin" \
                 "$root/usr/share/applications" "$root/usr/share/metainfo" \
                 "$root/usr/share/icons/hicolor/32x32/apps" \
                 "$root/usr/share/icons/hicolor/64x64/apps" \
                 "$root/usr/share/icons/hicolor/128x128/apps" \
                 "$root/usr/share/icons/hicolor/256x256/apps"

    cp -a -- "$app/." "$root/opt/arcode/"
    ln -s /opt/arcode/arcode "$root/usr/bin/arcode"
    install -m 644 -- installer/linux/ai.arcode.desktop \
        "$root/usr/share/applications/ai.arcode.desktop"
    install -m 644 -- installer/linux/ai.arcode.desktop.metainfo.xml \
        "$root/usr/share/metainfo/ai.arcode.desktop.metainfo.xml"

    icons=$root/opt/arcode/desktop-pkg/resources/icons
    [ -f "$icons/32x32.png" ] && install -m 644 -- "$icons/32x32.png" \
        "$root/usr/share/icons/hicolor/32x32/apps/ai.arcode.desktop.png"
    [ -f "$icons/64x64.png" ] && install -m 644 -- "$icons/64x64.png" \
        "$root/usr/share/icons/hicolor/64x64/apps/ai.arcode.desktop.png"
    [ -f "$icons/128x128.png" ] && install -m 644 -- "$icons/128x128.png" \
        "$root/usr/share/icons/hicolor/128x128/apps/ai.arcode.desktop.png"
    [ -f "$icons/128x128@2x.png" ] && install -m 644 -- "$icons/128x128@2x.png" \
        "$root/usr/share/icons/hicolor/256x256/apps/ai.arcode.desktop.png"

    installed_size=$(du -sk -- "$root" | cut -f1)
    deb_arch=$arch
    [ "$deb_arch" = x64 ] && deb_arch=amd64
    [ "$deb_arch" = arm64 ] && deb_arch=arm64

    cat > "$root/DEBIAN/control" <<EOF
Package: arcode
Version: $version
Section: devel
Priority: optional
Architecture: $deb_arch
Installed-Size: $installed_size
Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libasound2 | libasound2t64, libgbm1, libdrm2, libxss1, libxtst6, libatspi2.0-0 | libatspi2.0-0t64, libnotify4
Maintainer: e2sy <noreply@github.com>
Homepage: https://github.com/e2sy/arcode-opensource
Description: Open-source desktop workspace for code and AI sessions
 Arcode is an Electron shell around the open-source OpenCode engine,
 bundling a terminal, document previews and its own CLI. This build has
 no license gate, no activation step and no trial timer.
EOF

    cat > "$root/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
if [ -f /opt/arcode/electron/chrome-sandbox ]; then
    chown root:root /opt/arcode/electron/chrome-sandbox
    chmod 4755 /opt/arcode/electron/chrome-sandbox
fi
EOF

    deb=$release/$base.deb
    rm -f -- "$deb"
    # WSL/NTFS mounts expose directories as 0777; dpkg-deb requires 0755-0775.
    chmod 0755 -- "$root/DEBIAN"
    chmod 0644 -- "$root/DEBIAN/control"
    chmod 0755 -- "$root/DEBIAN/postinst"
    dpkg-deb --root-owner-group --build "$root" "$deb" >/dev/null
    printf '  %s\n' "$(du -h -- "$deb" | cut -f1)"
    artifacts+=("$deb")
fi

# --- AppImage ----------------------------------------------------------------
if [ "$want_appimage" -eq 1 ]; then
    tool=${APPIMAGETOOL:-}
    if [ -z "$tool" ]; then
        for candidate in "$repo/vendor/appimagetool-$arch.AppImage" "$(command -v appimagetool || true)"; do
            if [ -n "$candidate" ] && [ -x "$candidate" ]; then tool=$candidate; break; fi
        done
    fi
    [ -n "$tool" ] || die 'appimagetool not found (set APPIMAGETOOL or drop it in vendor/)'

    stage=$repo/build/linux/appimage
    rm -rf -- "$stage"
    root=$stage/Arcode.AppDir
    mkdir -p -- "$root/usr/bin/arcode-app" "$root/usr/share/applications" \
                 "$root/usr/share/icons/hicolor/256x256/apps"
    cp -a -- "$app/." "$root/usr/bin/arcode-app/"
    ln -s ../bin/arcode-app/arcode "$root/usr/bin/arcode"
    icon_src=$root/usr/bin/arcode-app/desktop-pkg/resources/icons/128x128@2x.png
    if [ -f "$icon_src" ]; then
        install -m 644 -- "$icon_src" "$root/arcode.png"
        install -m 644 -- "$icon_src" "$root/usr/share/icons/hicolor/256x256/apps/ai.arcode.desktop.png"
    fi
    install -m 644 -- installer/linux/ai.arcode.desktop "$root/ai.arcode.desktop"
    install -m 644 -- installer/linux/ai.arcode.desktop \
        "$root/usr/share/applications/ai.arcode.desktop"
    install -m 644 -- installer/linux/ai.arcode.desktop.metainfo.xml \
        "$root/usr/share/metainfo/ai.arcode.desktop.metainfo.xml"
    cat > "$root/AppRun" <<'EOF'
#!/bin/sh
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$here/usr/bin/arcode-app/arcode" "$@"
EOF
    chmod 755 -- "$root/AppRun"

    appimage=$release/$base.AppImage
    rm -f -- "$appimage"
    appimage_arch=$arch
    case $appimage_arch in
        x64) appimage_arch=x86_64 ;;
        arm64) appimage_arch=aarch64 ;;
    esac
    ARCH=$appimage_arch "$tool" --no-appstream "$root" "$appimage" >/dev/null 2>&1 || \
        ARCH=$appimage_arch "$tool" "$root" "$appimage" >/dev/null
    chmod 755 -- "$appimage"
    printf '  %s\n' "$(du -h -- "$appimage" | cut -f1)"
    artifacts+=("$appimage")
fi

# --- checksums ---------------------------------------------------------------
# Merge instead of overwrite: a Windows and a Linux run can both feed the file.
sums=$release/SHA256SUMS.txt
tmp=$sums.tmp
{
    if [ -f "$sums" ]; then
        while IFS= read -r line; do
            [ -n "$line" ] || continue
            name=${line##*  }
            keep=1
            for produced in "${artifacts[@]}"; do
                [ "$name" = "$(basename -- "$produced")" ] && keep=0
            done
            [ "$keep" -eq 1 ] && printf '%s\n' "$line"
        done < "$sums"
    fi
    for artifact in "${artifacts[@]}"; do
        printf '%s  %s\n' "$(sha256sum "$artifact" | awk '{print $1}')" "$(basename -- "$artifact")"
    done
} | sort -k2 > "$tmp"
mv -- "$tmp" "$sums"

printf '\nChecksums (%s):\n' "$(basename -- "$sums")"
cat -- "$sums"
