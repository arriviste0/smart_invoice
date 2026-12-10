param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^https://')]
  [string]$WorkerUrl
)

$projectRoot = Split-Path -Parent $PSScriptRoot
$configPath = Join-Path $projectRoot 'web\license-config.js'
$normalizedUrl = $WorkerUrl.TrimEnd('/')
$config = Get-Content -LiteralPath $configPath -Raw
$config = [regex]::Replace($config, "SERVICE_URL: '[^']*'", "SERVICE_URL: '$normalizedUrl'")
$config = [regex]::Replace($config, 'ENFORCED: (true|false)', 'ENFORCED: true')
Set-Content -LiteralPath $configPath -Value $config -Encoding utf8

foreach ($target in @('android\app\src\main\assets\license-config.js', 'release\license-config.js')) {
  $dest = Join-Path $projectRoot $target
  if (Test-Path -LiteralPath (Split-Path -Parent $dest)) {
    Copy-Item -LiteralPath $configPath -Destination $dest -Force
  }
}
Write-Output 'Device activation is enabled in web/, release/, and Android assets.'
Write-Output 'Build a new release APK from the android folder before distributing it.'
