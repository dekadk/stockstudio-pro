# =============================================================================
# StockStudio Pro - Interactive Secure Wrapper for Owner License Issuance
#
# Modes:
#   Default (Issue):   Prompts securely (masked) for Production Super Admin Key
#                      and Vault Passphrase, calls issue-owner-license-prod.mjs
#                      with --confirm-production via stdin, never logs secrets.
#   -DecryptToClipboard: Prompts for Vault Passphrase and copies the decrypted
#                      license key directly to Windows Clipboard without display.
# =============================================================================
param(
  [switch]$DecryptToClipboard,
  [string]$VaultDir = "E:\2. Microstock\TOOL\Data Penting StockStudio Pro",
  [string]$CustomerEmail = "",
  [string]$CustomerName = "StockStudio Pro Owner",
  [string]$Notes = "First StockStudio Pro production owner license"
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$nodeScript = Join-Path $scriptDir "issue-owner-license-prod.mjs"

function Convert-SecureStringToPlain([System.Security.SecureString]$sec) {
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try {
    return [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

if ($DecryptToClipboard) {
  $encPath = Join-Path $VaultDir "stockstudio-pro-owner-license.enc.json"
  if (-not (Test-Path -LiteralPath $encPath)) {
    throw "Encrypted vault not found at: $encPath"
  }
  $secPass = Read-Host -Prompt "Enter Vault Encryption Passphrase (hidden)" -AsSecureString
  $pass = Convert-SecureStringToPlain $secPass
  try {
    $payload = @{ vault_path = $encPath; passphrase = $pass } | ConvertTo-Json -Compress
    $rawKey = $payload | node $nodeScript --decrypt-for-clipboard
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($rawKey)) {
      throw "Failed to decrypt owner license vault."
    }
    Set-Clipboard -Value $rawKey.Trim()
    Write-Host "Owner license key decrypted and copied to Windows Clipboard (not displayed)." -ForegroundColor Green
  } finally {
    $pass = $null; $payload = $null; $rawKey = $null; $secPass = $null
  }
  exit 0
}

Write-Host "=== StockStudio Pro - PRODUCTION Owner License Issuance ===" -ForegroundColor Yellow
Write-Host "Target API : https://stockstudio-pro-license-production.pages.dev"
Write-Host "Plan       : perpetual / lifetime / desktop + vectorizer_extension / 2 devices"
Write-Host "Vault Dir  : $VaultDir"
$confirm = Read-Host -Prompt "Type ISSUE-PRODUCTION-OWNER to confirm creating ONE production license"
if ($confirm -ne "ISSUE-PRODUCTION-OWNER") {
  Write-Host "Aborted. No production API call was made." -ForegroundColor Cyan
  exit 0
}

$secAdmin = Read-Host -Prompt "Enter Production Super Admin Key (ssadm_..., hidden)" -AsSecureString
$secPass1 = Read-Host -Prompt "Enter NEW Vault Encryption Passphrase (>= 16 chars, hidden)" -AsSecureString
$secPass2 = Read-Host -Prompt "Confirm Vault Encryption Passphrase (hidden)" -AsSecureString

$adminKey = Convert-SecureStringToPlain $secAdmin
$pass1 = Convert-SecureStringToPlain $secPass1
$pass2 = Convert-SecureStringToPlain $secPass2

try {
  if ($pass1 -ne $pass2) {
    throw "Vault passphrases do not match. Aborted."
  }
  if ($pass1.Length -lt 16) {
    throw "Vault passphrase must be at least 16 characters. Aborted."
  }
  $payload = @{
    admin_api_key  = $adminKey
    passphrase     = $pass1
    vault_dir      = $VaultDir
    customer_email = $CustomerEmail
    customer_name  = $CustomerName
    notes          = $Notes
  } | ConvertTo-Json -Compress

  $payload | node $nodeScript --confirm-production
  if ($LASTEXITCODE -ne 0) {
    throw "License issuance script exited with code $LASTEXITCODE."
  }
} finally {
  $adminKey = $null; $pass1 = $null; $pass2 = $null; $payload = $null
  $secAdmin = $null; $secPass1 = $null; $secPass2 = $null
}
