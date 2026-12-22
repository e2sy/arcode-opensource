# Releasing

How to publish this repository and its binaries to GitHub.

## What goes where

| Content | Where | Why |
| --- | --- | --- |
| `README.md`, `LICENSE`, `docs/`, `scripts/`, `installer/`, `src/` | Git repository | Text source, diffs cleanly, no file exceeds 100 MB |
| `app/` | GitHub Release asset (inside portable zip) | Contains `electron.exe` (~235 MB), `opencode-cli.exe` (~258 MB), `freebuff.exe` (~127 MB) — over GitHub's 100 MB per-file limit |
| `release/arcode-opensource-setup.exe` | GitHub Release asset | Installer (~300 MB) |
| `release/arcode-opensource-2027.2.21.21-v2-beta-win-x64.zip` | GitHub Release asset | Portable runtime |
| `release/SHA256SUMS.txt` | Git repository **and** Release asset | Lets users verify downloads |

`app/` and `release/*.zip|*.exe` are already listed in `.gitignore`.

## First push

```powershell
git init -b main
git add .
git commit -m "Initial open-source release: Arcode desktop workspace (gate-free)"
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```

## Publishing a release

Using the GitHub CLI (if installed):

```powershell
git tag -a v2027.2.21.21-v2-beta -m "Arcode Open Source 2027.2.21.21-v2-beta"
git push origin main --tags

gh release create v2027.2.21.21-v2-beta `
  release\arcode-opensource-setup.exe `
  release\arcode-opensource-2027.2.21.21-v2-beta-win-x64.zip `
  release\SHA256SUMS.txt `
  --title "Arcode Open Source 2027.2.21.21-v2-beta" `
  --notes "Gate-free open-source build. No license key, no activation, no trial."
```

Without `gh`: open the repository on GitHub → **Releases** → **Draft a new
release**, choose the tag, and attach the three files from `release/`.

> Use **Releases**, not the repository file uploader: the web uploader rejects
> files above 25 MB and the repository itself rejects files above 100 MB.

## Release checklist

- [ ] `scripts\build.ps1` ran clean (installer + archive + verify PASS)
- [ ] `release\SHA256SUMS.txt` updated
- [ ] Launch test: `app\arcode.exe` opens without any activation prompt
- [ ] `node scripts\apply-opensource-patch.mjs app` reports "already patched"
- [ ] No `private.pem`, `licenses.json`, or license-server files in the tree
- [ ] Version in `app\VERSION`, `package.json`, and `CHANGELOG.md` agree
- [ ] `release\arcode-opensource-setup.exe` and `app\arcode.exe` carry the
      Authenticode signature (set `ARCODE_SIGN_THUMBPRINT` / `ARCODE_SIGN_PFX`,
      or run `scripts\sign-windows.ps1` after the build — see
      [CODE-SIGNING.md](CODE-SIGNING.md))

## Version bumps

1. Edit `app\VERSION` and `src\desktop\package.json` (`version`).
2. Update the root `package.json`, `installer\arcode-opensource.iss`
   (`MyAppVersion`), `CHANGELOG.md`, and the archive name in `README.md`.
3. Re-run `scripts\build.ps1`.
4. Commit, tag, release.
