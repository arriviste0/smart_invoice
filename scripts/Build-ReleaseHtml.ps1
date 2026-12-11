$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$webDir = Join-Path $projectRoot 'web'
$outPath = Join-Path $projectRoot 'release\index.html'

$html = [System.IO.File]::ReadAllText((Join-Path $webDir 'index.html'), [System.Text.Encoding]::UTF8)

# Inline launcher icon so standalone index.html works with zero missing local assets
$iconPath = Join-Path $webDir 'assets\app-launcher-192.png'
if (Test-Path -LiteralPath $iconPath) {
  $iconB64 = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($iconPath))
  $iconUri = "data:image/png;base64,$iconB64"
  $html = $html.Replace('href="assets/app-launcher-192.png"', "href=""$iconUri""")
  $html = $html.Replace('src="assets/app-launcher-192.png"', "src=""$iconUri""")
}

$publicOcrConfig = "// Public defaults (API keys intentionally omitted)`nwindow.VYAPAR_OCR_CONFIG = {""aiProvider"":""groq"",""paddleUrl"":""http://127.0.0.1:8765""};`n"

$scriptFiles = @(
  'license-config.js',
  'companies.js',
  'license.js',
  'custom-units.js',
  'payment-ageing.js',
  'xlsx.full.min.js',
  'exports.js',
  'ocr-config.js',
  'invoice-scanner.js'
)

foreach ($name in $scriptFiles) {
  $tag = "<script src=""$name""></script>"
  if (-not $html.Contains($tag)) {
    throw "Expected script tag not found in web/index.html: $tag"
  }
  if ($name -eq 'ocr-config.js') {
    $js = $publicOcrConfig
  } else {
    $js = [System.IO.File]::ReadAllText((Join-Path $webDir $name), [System.Text.Encoding]::UTF8)
  }
  $js = [System.Text.RegularExpressions.Regex]::Replace($js, '</script', '<\/script', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
  $inline = "<script>`n/* === bundled: $name === */`n$js`n</script>"
  $html = $html.Replace($tag, $inline)
}

[System.IO.File]::WriteAllText($outPath, $html, [System.Text.UTF8Encoding]::new($false))
Write-Output "Built self-contained release HTML: $outPath"
