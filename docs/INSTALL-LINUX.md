# Installing on Linux

Two supported paths: the portable tarball, or the installer script against a
tree you built yourself.

## From the tarball

```bash
tar -xzf arcode-opensource-2027.2.21.21-v2-beta-linux-x64.tar.gz -C ~/.local/lib/arcode --strip-components=0
~/.local/lib/arcode/arcode
```

Or let the installer place it:

```bash
tar -xzf arcode-opensource-2027.2.21.21-v2-beta-linux-x64.tar.gz -C /tmp
bash /tmp/installer/linux/install.sh --from /tmp
```

Wait — the tarball contains the runtime, not the installer script. Extract it
anywhere and run the launcher directly, or copy it into `~/.local/lib/arcode`
and symlink:

```bash
mkdir -p ~/.local/lib ~/.local/bin
tar -xzf arcode-opensource-2027.2.21.21-v2-beta-linux-x64.tar.gz -C ~/.local/lib/arcode
ln -sfn ../lib/arcode/arcode ~/.local/bin/arcode
```

Then run `arcode` from a shell. For a menu entry, install the desktop files:

```bash
install -Dm644 installer/linux/ai.arcode.desktop ~/.local/share/applications/ai.arcode.desktop
install -Dm644 installer/linux/ai.arcode.desktop.metainfo.xml ~/.local/share/metainfo/ai.arcode.desktop.metainfo.xml
install -Dm644 ~/.local/lib/arcode/desktop-pkg/resources/icons/128x128.png \
    ~/.local/share/icons/hicolor/128x128/apps/ai.arcode.desktop.png
update-desktop-database ~/.local/share/applications
```

## From a source build

```bash
bash scripts/build-linux.sh
bash installer/linux/install.sh --from build/linux/arcode
```

See [BUILDING-LINUX.md](BUILDING-LINUX.md) for prerequisites and flags.

## Package installs

```bash
sudo apt install ./arcode-opensource-2027.2.21.21-v2-beta-linux-x64.deb
chmod +x arcode-opensource-2027.2.21.21-v2-beta-linux-x64.AppImage
./arcode-opensource-2027.2.21.21-v2-beta-linux-x64.AppImage
```

The `.deb` installs to `/opt/arcode` with `/usr/bin/arcode` as the entry point
and declares `Recommends: tor`, so `apt install ./arcode-*.deb` installs Tor
from the distro repositories automatically. If Tor is still missing (AppImage,
tarball, `dpkg -i` without recommends), the launcher shows an **Install Tor?**
prompt with your distro's package command and can run it via `pkexec` or copy
it. Choose **Don't ask again** to hide the prompt (stored at
`~/.config/arcode/no-tor-prompt`), or launch with `ARCODE_NO_TOR_PROMPT=1`.
The AppImage needs `libfuse2` on Ubuntu 24.04 (`sudo apt install libfuse2t64`).

## Where state lives

| Path | Content |
| --- | --- |
| `~/.config/arcode-electron` | Electron `userData`: settings, window state, session index |
| `~/.cache/arcode-electron` | Chromium cache, GPU shader cache |
| `~/.config/arcode` | CLI configuration when the engine writes one |
| `~/.config/arcode/no-tor-prompt` | Marker written by "Don't ask again" in the missing-Tor prompt (`$XDG_CONFIG_HOME` respected) |

Nothing is sent to a license server. There is no activation file.

## Uninstall

```bash
bash installer/linux/install.sh --uninstall
rm -rf ~/.config/arcode-electron ~/.cache/arcode-electron
```

Or, for a package install: `sudo apt remove arcode`.

## Requirements

- glibc distro, x64 or arm64
- A working GPU stack or software rendering (`ARCODE_DISABLE_GPU=1`)
- X11 or Wayland; Wayland is detected from `XDG_SESSION_TYPE`
- `libfuse2` only for the AppImage

## Known limits on this build

- Helper binaries: the Linux build can carry `deps/wireproxy` and
  `deps/impersonate` (fetched by `scripts/fetch-deps.mjs`); Tor comes from the
  distro package (`tor` on `PATH`), the `.deb` `Recommends: tor` install, or a
  binary dropped in `deps/tor/`. AppImage/tarball builds offer to install Tor
  when it is missing. The `freebuff/` auxiliary engine is Windows-only.
- Auto-update is not wired for Linux; replace the tree to upgrade.

## Engine binary

The engine (`resources/opencode-cli`) is resolved at build and install time
from the pinned official `sst/opencode` GitHub release **`v2.6.7`**, or an
explicit vendor/npm override. If it is missing after an upgrade the window
still opens but sessions fail with `spawn ... ENOENT`. Fix it in place:

```bash
node scripts/fetch-engine.mjs --target ~/.local/lib/arcode/desktop-pkg/resources --source github --version 2.6.7
node scripts/apply-opensource-patch.mjs ~/.local/lib/arcode
```

Linux chat requires `v2.6.7`; the old npm `1.19.6` engine lacks the REST/chat
API needed for `native` API models and follow-up prompts.

The launcher also seeds it from an `opencode` CLI on `PATH`.
