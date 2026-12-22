# Code signing (Windows)

Why SmartScreen says "Windows protected your PC" — and what the build scripts
do about it.

## What SmartScreen looks at

| Factor | Effect |
| --- | --- |
| No Authenticode signature | Prompt: "Unknown publisher" + reputation warning |
| Signature from a CA-issued certificate, low download volume | Prompt loses "Unknown publisher" but reputation is built over time |
| Extended Validation (EV) certificate | Immediate SmartScreen reputation |
| File hash seen on many machines | Reputation accrues per file and per certificate |

An unsigned, freshly built Electron installer with packed engines is also a
first-match for heuristic scanners: the installer is a new binary, the payload
is ~300 MB of opaque archives, and nothing vouches for either. A valid
signature from a trusted CA is what answers that.

## Options that clear the prompt

| Route | Cost | Notes |
| --- | --- | --- |
| **SignPath Foundation** | Free for open source | Application review before first signature. GitHub Actions integration. Best fit for this repository. |
| **Azure Trusted Signing** | ~US$9.99 / month | Microsoft-run CA. One-time identity validation, then `TrustedSigning` action or `signtool` with a dlib. Short-lived certificates, no hardware token. |
| **OV certificate** | ~US$200+ / year | CA-issued, requires key on a hardware token or cloud HSM. Reputation accrues from zero. |
| **EV certificate** | ~US$300-500 / year | CA-issued, identity verified. Carries immediate SmartScreen reputation. |

A self-signed certificate is **not** one of the options: it only means
something on machines that trust that exact certificate.

## The scripts

| Script | Job |
| --- | --- |
| `scripts\sign-windows.ps1` | Authenticode-sign files with SHA-256 + an RFC 3161 timestamp, then run `signtool verify /pa /all` |
| `scripts\new-dev-cert.ps1` | Create a self-signed code-signing certificate for pipeline testing |

`sign-windows.ps1` finds `signtool.exe` on its own:

1. `signtool.exe` on `PATH`
2. the newest x64 `signtool.exe` under `Windows Kits\10\bin`
3. otherwise it downloads the NuGet package
   `Microsoft.Windows.SDK.BuildTools` and caches the tool in
   `%LOCALAPPDATA%\arcode-signing\sdk-buildtools`

### Sign everything in a release build

Store certificate (imported into `Cert:\CurrentUser\My`):

```powershell
$env:ARCODE_SIGN_THUMBPRINT = '0123456789ABCDEF0123456789ABCDEF01234567'
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1
```

PFX file:

```powershell
$env:ARCODE_SIGN_PFX = 'C:\keys\arcode.pfx'
$env:ARCODE_SIGN_PFX_PASSWORD = 'secret'
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\package-release.ps1
```

With either variable set, `package-release.ps1` signs:

- `app\arcode.exe` **before** zipping, so the signed launcher is inside the
  portable archive;
- every `release\*.exe` (the Inno Setup installer) **before**
  `release\SHA256SUMS.txt` is written, so the published hashes cover the
  signed bytes.

Without the variables the step is skipped and the build is unchanged.

### Sign one file by hand

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\sign-windows.ps1 `
  -Path release\arcode-opensource-setup.exe,app\arcode.exe `
  -Thumbprint 0123456789ABCDEF0123456789ABCDEF01234567
```

Other parameters: `-PfxPath`, `-PfxPassword`, `-TimestampUrl`
(default `http://timestamp.digicert.com`), `-MachineStore` (adds `/sm` for
`Cert:\LocalMachine\My`), `-Recurse` (walk directories), `-VerifyOnly`.

## What gets signed and what does not

| File | Signed | Why |
| --- | --- | --- |
| `app\arcode.exe` | Yes | This repo's launcher |
| `release\arcode-opensource-setup.exe` | Yes | The file SmartScreen examines on download |
| `app\electron\electron.exe` | No | Already carries the Electron authors' signature; re-signing replaces it |
| `app\desktop-pkg\resources\opencode-cli.exe` | No | Hash-locked by `opencode-cli.exe.hash`; `scripts\verify.ps1` fails if the bytes change |
| `release\*-win-x64.zip` | No | Zip archives have no Authenticode slot; the launcher inside is signed |

## Testing the pipeline with a local certificate

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\new-dev-cert.ps1
```

Creates `CN=Arcode Local Dev` in `Cert:\CurrentUser\My` (3 years, RSA 3072)
and exports `%LOCALAPPDATA%\arcode-signing\arcode-dev.cer` + `.pfx`
(password `arcode-dev`). Prints the thumbprint.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\sign-windows.ps1 `
  -Path app\arcode.exe -Thumbprint <thumbprint> -AllowUntrusted
```

`-AllowUntrusted` turns the expected "certificate chain is not trusted" verify
result into a note. `-Trust` on `new-dev-cert.ps1` imports the `.cer` into
`CurrentUser\Root` and `CurrentUser\TrustedPublisher` (Windows shows a consent
dialog) so this machine alone treats the signature as trusted. Neither clears
SmartScreen on other machines.

## CI signing

For Azure Trusted Signing, add a step after the installer build. Repository
variables hold the endpoint, account and certificate profile; the service
principal comes from OIDC.

```yaml
permissions:
  id-token: write
  contents: read

steps:
  - uses: azure/login@v2
    with:
      client-id: ${{ secrets.AZURE_CLIENT_ID }}
      tenant-id: ${{ secrets.AZURE_TENANT_ID }}
      subscription-id: ${{ secrets.AZURE_SUBSCRIPTION_ID }}

  - uses: azure/trusted-signing-action@v0
    with:
      endpoint: ${{ vars.AZURE_SIGNING_ENDPOINT }}
      trusted-signing-account-name: ${{ vars.AZURE_SIGNING_ACCOUNT }}
      certificate-profile-name: ${{ vars.AZURE_SIGNING_PROFILE }}
      files-folder: ${{ github.workspace }}\release
      files-folder-filter: exe
      file-digest: SHA256
      timestamp-rfc3161: http://timestamp.acs.microsoft.com
      timestamp-digest: SHA256
```

For SignPath Foundation, follow the project onboarding: the workflow uploads
the installer, SignPath signs on its hardware and returns the signed artifact.

## Verify a download

```powershell
Get-AuthenticodeSignature .\arcode-opensource-setup.exe | Format-List Status, SignerCertificate, TimeStamperCertificate
signtool verify /pa /all /v .\arcode-opensource-setup.exe
```

`Status: Valid` with a `SignerCertificate` naming the publisher is the
signature check. Compare the SHA-256 against `release\SHA256SUMS.txt` for the
byte check.
