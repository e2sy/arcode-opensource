#requires -Version 5.1
<#
.SYNOPSIS
    Creates a self-signed code-signing certificate for local test builds.

.DESCRIPTION
    Makes a CN=<Name> code-signing certificate in CurrentUser\My, exports the
    public .cer and a password-protected .pfx to -OutDir, and prints the
    SHA-1 thumbprint for scripts\sign-windows.ps1.

    This certificate is NOT from a public CA. Signing with it proves the
    pipeline works and labels the binary with a publisher name on machines
    that already trust the cert; it does not build SmartScreen reputation.
    For that, use a CA-issued certificate or a signing service - see
    docs/CODE-SIGNING.md.

.PARAMETER Name
    Subject common name. Default: "Arcode Local Dev".

.PARAMETER OutDir
    Where the .cer and .pfx land. Default: %LOCALAPPDATA%\arcode-signing

.PARAMETER PfxPassword
    Password for the exported .pfx. Default: "arcode-dev".

.PARAMETER Years
    Validity in years. Default: 3.

.PARAMETER Trust
    Also import the .cer into CurrentUser\Root and CurrentUser\TrustedPublisher
    so this machine treats the signature as trusted. Windows shows a consent
    dialog when the root store is touched.

.PARAMETER Force
    Create a new certificate even if one with this subject already exists.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\new-dev-cert.ps1

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\new-dev-cert.ps1 -Trust
#>
[CmdletBinding()]
param(
    [string]$Name = 'Arcode Local Dev',

    [string]$OutDir = (Join-Path $env:LOCALAPPDATA 'arcode-signing'),

    [string]$PfxPassword = 'arcode-dev',

    [int]$Years = 3,

    [switch]$Trust,

    [switch]$Force
)

$ErrorActionPreference = 'Stop'

$subject = 'CN=' + $Name
$existing = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert -ErrorAction SilentlyContinue |
    Where-Object { $_.Subject -eq $subject -and $_.NotAfter -gt (Get-Date) } |
    Sort-Object NotAfter -Descending |
    Select-Object -First 1

if ($existing -and -not $Force) {
    $cert = $existing
    Write-Host ("reusing certificate: " + $cert.Thumbprint)
} else {
    $cert = New-SelfSignedCertificate `
        -Type CodeSigningCert `
        -Subject $subject `
        -FriendlyName $Name `
        -KeyAlgorithm RSA `
        -KeyLength 3072 `
        -HashAlgorithm SHA256 `
        -KeyExportPolicy Exportable `
        -KeyUsage DigitalSignature `
        -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3') `
        -CertStoreLocation Cert:\CurrentUser\My `
        -NotAfter (Get-Date).AddYears($Years)
    Write-Host ("created certificate: " + $cert.Thumbprint)
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$cerPath = Join-Path $OutDir 'arcode-dev.cer'
$pfxPath = Join-Path $OutDir 'arcode-dev.pfx'

Export-Certificate -Cert $cert -FilePath $cerPath -Force | Out-Null
$sec = ConvertTo-SecureString -String $PfxPassword -AsPlainText -Force
Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $sec -Force | Out-Null

Write-Host ''
Write-Host ("subject:    " + $cert.Subject)
Write-Host ("thumbprint: " + $cert.Thumbprint)
Write-Host ("expires:    " + $cert.NotAfter.ToString('yyyy-MM-dd'))
Write-Host ("cer:        " + $cerPath)
Write-Host ("pfx:        " + $pfxPath + "  (password: " + $PfxPassword + ")")

if ($Trust) {
    foreach ($store in 'Root', 'TrustedPublisher') {
        $target = "Cert:\CurrentUser\$store"
        Import-Certificate -FilePath $cerPath -CertStoreLocation $target -ErrorAction Stop | Out-Null
        Write-Host ("trusted:    " + $store)
    }
}

Write-Host ''
Write-Host 'Sign with:'
Write-Host ("  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\sign-windows.ps1 -Path <file> -Thumbprint " + $cert.Thumbprint)
Write-Host 'or with the exported pfx:'
Write-Host ("  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\sign-windows.ps1 -Path <file> -PfxPath `"" + $pfxPath + "`" -PfxPassword " + $PfxPassword)
exit 0
