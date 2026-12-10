param(
  [string]$EnvPath = ''
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $EnvPath) { $EnvPath = Join-Path $projectRoot '.env' }
if (-not (Test-Path -LiteralPath $EnvPath)) {
  throw "No .env file found at $EnvPath. Copy .env.example to .env and fill in GROQ_API_KEY and GROQ_MODEL first."
}

$envMap = @{}
foreach ($raw in Get-Content -LiteralPath $EnvPath) {
  $line = $raw.Trim()
  if (-not $line -or $line.StartsWith('#')) { continue }
  $eq = $line.IndexOf('=')
  if ($eq -le 0) { continue }
  $k = $line.Substring(0, $eq).Trim().ToUpperInvariant()
  $v = $line.Substring($eq + 1).Trim().Trim('"').Trim("'")
  if ($v) { $envMap[$k] = $v }
}

$config = [ordered]@{
  groqApiKey = $envMap['GROQ_API_KEY']
  groqModel  = if ($envMap['GROQ_MODEL']) { $envMap['GROQ_MODEL'] } else { 'meta-llama/llama-4-scout-17b-16e-instruct' }
  paddleUrl  = if ($envMap['PADDLE_OCR_URL']) { $envMap['PADDLE_OCR_URL'] } else { 'http://127.0.0.1:8765' }
}

$jsContent = "// Generated from .env by scripts/Sync-OcrEnv.ps1 (gitignored - keep private)`nwindow.VYAPAR_OCR_CONFIG = " + ($config | ConvertTo-Json -Compress) + ";`n"

foreach ($dir in @('web', 'release', 'android\app\src\main\assets')) {
  $destDir = Join-Path $projectRoot $dir
  if (Test-Path -LiteralPath $destDir) {
    Set-Content -LiteralPath (Join-Path $destDir 'ocr-config.js') -Value $jsContent -Encoding utf8
  }
}

Write-Output 'Synced ocr-config.js into web/, release/, and android/app/src/main/assets/.'
Write-Output 'Rebuild the Android APK if you want the baked config inside release/Vyapar-Sathi-v2.0.2.apk.'
