param(
  [string]$EnvPath = ''
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $EnvPath) { $EnvPath = Join-Path $projectRoot '.env' }
if (-not (Test-Path -LiteralPath $EnvPath)) {
  throw "No .env file found at $EnvPath. Copy .env.example to .env and fill in your AI provider keys first."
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
  aiProvider = if ($envMap['AI_PROVIDER']) { $envMap['AI_PROVIDER'].ToLowerInvariant() } else { 'groq' }
  paddleUrl  = if ($envMap['PADDLE_OCR_URL']) { $envMap['PADDLE_OCR_URL'] } else { 'http://127.0.0.1:8765' }
  providers  = [ordered]@{
    groq       = [ordered]@{ apiKey = $envMap['GROQ_API_KEY']; model = if ($envMap['GROQ_MODEL']) { $envMap['GROQ_MODEL'] } else { 'qwen/qwen3.8-27b' }; endpoint = '' }
    gemini     = [ordered]@{ apiKey = $envMap['GEMINI_API_KEY']; model = if ($envMap['GEMINI_MODEL']) { $envMap['GEMINI_MODEL'] } else { 'gemini-3.8-flash' }; endpoint = '' }
    openai     = [ordered]@{ apiKey = $envMap['OPENAI_API_KEY']; model = if ($envMap['OPENAI_MODEL']) { $envMap['OPENAI_MODEL'] } else { 'gpt-4o-mini' }; endpoint = '' }
    claude     = [ordered]@{ apiKey = $envMap['CLAUDE_API_KEY']; model = if ($envMap['CLAUDE_MODEL']) { $envMap['CLAUDE_MODEL'] } else { 'claude-sonnet-4-5' }; endpoint = '' }
    documentai = [ordered]@{ apiKey = $envMap['DOCUMENT_AI_TOKEN']; model = 'invoice-parser'; endpoint = $envMap['DOCUMENT_AI_ENDPOINT'] }
  }
}

$jsContent = "// Generated from .env by scripts/Sync-OcrEnv.ps1 (gitignored - keep private)`nwindow.VYAPAR_OCR_CONFIG = " + ($config | ConvertTo-Json -Depth 5 -Compress) + ";`n"

foreach ($dir in @('web', 'release', 'android\app\src\main\assets')) {
  $destDir = Join-Path $projectRoot $dir
  if (Test-Path -LiteralPath $destDir) {
    Set-Content -LiteralPath (Join-Path $destDir 'ocr-config.js') -Value $jsContent -Encoding utf8
  }
}

Write-Output 'Synced ocr-config.js into web/, release/, and android/app/src/main/assets/.'
Write-Output 'Rebuild the Android APK if you want the baked config inside release/Vyapar-Sathi-v2.0.2.apk.'
