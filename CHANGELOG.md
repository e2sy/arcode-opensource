# Changelog

All notable changes to Arcode are documented here. Versions follow the
application's own version scheme (see `app/VERSION`).

## [Unreleased]

### Added

- `scripts/apply-opensource-patch.mjs` flags: `--check` (exit 1 when the
  bundle still needs patching), `--dry-run` (print planned change set and
  resulting SHA-256), `--json` (machine-readable output).
- `scripts/check-repo.mjs` — repository health checks: required files, local
  markdown links, npm script wiring, forbidden secret material, 100 MB file
  limit, source bundle gate state, placeholder markers.
- `scripts/inventory.mjs` — file counts, sizes by area/extension, largest files.
- Docs: `docs/FAQ.md`, `docs/SOURCE-MAP.md`, `docs/SECURITY-MODEL.md`,
  `docs/TROUBLESHOOTING.md`.
- `CONTRIBUTORS.md`, `CITATION.cff`, issue templates, pull request template.
- CI: patch `--check`, repo checks, inventory output.

### Changed

- Root `package.json` gains `patch:check`, `patch:dry`, `check`, `inventory`
  scripts.
- Commit authorship aligned to the repository owner's GitHub account.

### Fixed

- Shield dialog showed `HTTP 404` when the running engine used the legacy
  `/_olliecode/*` route prefix. The renderer fetch helper now normalises the
  base URL to its origin and retries the alternate prefix on an empty 404;
  verifiers check the fallback and still reject stale ollie-prefix calls.

## [2027.2.21.21-v2-beta] — 2026-12-21

Open-source release.

### Removed

- Machine-locked license gate at startup. The app no longer reads a license
  cache, checks a token, binds to a hardware id, or shows an activation dialog.
- License server calls (`/api/activate`, `/api/trial`, `/api/validate`) from
  the application bundle — the code paths that referenced them are unreachable.
- License IPC handler registration (`license-status`, `license-activate`,
  `license-trial`, `license-manage-open`, `license-full-key`, …).
- Build-time obfuscation for the public bundle; the readable main bundle is
  the source of truth.
- Private signing keys, license-server test data, and self-signed test TLS
  material from the shipped tree.

### Changed

- Version-locked `2027.x` behaviour branches in the main bundle are now
  unconditional, so the app no longer relies on the version string to behave
  as a private build.
- Added repo tooling: deterministic gate-removal patch, full verification
  script, staging/build script, portable packaging script, GitHub Actions CI.

### Added

- Professional repository layout (`src/`, `scripts/`, `docs/`, `installer/`).
- Inno Setup installer for the open-source build (`release/arcode-opensource-setup.exe`).
- Portable ZIP (`release/arcode-opensource-2027.2.21.21-win-x64.zip`) and
  `SHA256SUMS.txt`.

## Earlier versions

Earlier builds were distributed privately and had no public changelog.
