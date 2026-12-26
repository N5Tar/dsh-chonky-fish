$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$subject = 'CN=ChonkyFish Local Development Only'
$cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
    Where-Object { $_.Subject -eq $subject -and $_.HasPrivateKey -and $_.NotBefore -le (Get-Date) -and $_.NotAfter -gt (Get-Date) } |
    Sort-Object NotAfter -Descending | Select-Object -First 1
if (!$cert) {
    throw 'No current ChonkyFish development certificate with a private key in CurrentUser\My.'
}
$sample = [IO.Path]::GetTempFileName()
$path = [IO.Path]::ChangeExtension($sample, 'ps1')
$owned = $sample
try {
    [IO.File]::Move($sample, $path)
    $owned = $path
    Set-Content -LiteralPath $path -Value "# ChonkyFish signing test" -Encoding Unicode
    $null = Set-AuthenticodeSignature -LiteralPath $path -Certificate $cert -HashAlgorithm SHA256
    $signature = Get-AuthenticodeSignature -LiteralPath $path
    if ($signature.SignerCertificate.Thumbprint -ne $cert.Thumbprint) { throw 'Unexpected signer' }
    $block = Get-Content -LiteralPath $path | Where-Object { $_ -match '^# [A-Za-z0-9+/]+=*$' }
    $cms = New-Object System.Security.Cryptography.Pkcs.SignedCms
    $cms.Decode([Convert]::FromBase64String(($block -replace '^# ', '') -join ''))
    $cms.CheckSignature($true)
    if ($signature.Status -eq 'HashMismatch') { throw 'Original sample hash mismatch' }
    $content = [IO.File]::ReadAllText($path)
    [IO.File]::WriteAllText($path, $content.Replace('signing test', 'altered test'), [Text.Encoding]::Unicode)
    $altered = Get-AuthenticodeSignature -LiteralPath $path
    if ($altered.Status -ne 'HashMismatch') { throw "Expected HashMismatch, got $($altered.Status)" }
    [PSCustomObject]@{ Subject = $cert.Subject; Thumbprint = $cert.Thumbprint; Expires = $cert.NotAfter
        Signature = 'CMS verified'; WindowsTrust = $signature.Status; Details = $signature.StatusMessage }
} finally {
    [IO.File]::Delete($owned)
}
