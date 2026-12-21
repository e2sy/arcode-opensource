# Security Policy

## Reporting a vulnerability

Open a private GitHub Security Advisory on the repository (Security → Report a
vulnerability) with:

- a short description of the issue,
- reproduction steps on Windows x64,
- the version from `app\VERSION`.

Do not open a public issue for exploitable findings, and do not include secrets
or personal data in the report.

## Scope

In scope: the desktop shell, preload bridge, renderer bundle, build and patch
scripts, installer script, and shipped dependencies.

## Not shipped

This repository intentionally contains **no** signing keys, no license-server
code, no license database, and no customer records. If you find any of those in
the tree, treat it as a security bug and report it immediately..
