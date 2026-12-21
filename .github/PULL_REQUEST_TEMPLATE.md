## What changed

<!-- one or two lines; link the issue if there is one -->

## Area

- [ ] Desktop app (`src/desktop`)
- [ ] Patch tooling (`scripts/apply-opensource-patch.mjs`)
- [ ] Build / installer
- [ ] Docs
- [ ] CI

## Verification

Paste the output of:

```powershell
node scripts\apply-opensource-patch.mjs src\desktop --check
node scripts\check-repo.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify.ps1
```

<!-- If verify.ps1 cannot run here (no app/ tree), say so and paste check-repo output only. -->

## Checklist

- [ ] One topic in this PR
- [ ] No license gate, activation, trial timer, telemetry gate, or private key material reintroduced
- [ ] `node scripts\check-repo.mjs` passes
- [ ] `node scripts\apply-opensource-patch.mjs src\desktop --check` exits 0
- [ ] Commits authored with my GitHub account email (so I appear in Contributors)
- [ ] Docs updated where behaviour changed
