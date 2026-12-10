param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^https://')]
  [string]$WorkerUrl
)

$taskRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$configPath = Join-Path $taskRoot 'license-config.js'
$normalizedUrl = $WorkerUrl.TrimEnd('/')
$config = Get-Content -LiteralPath $configPath -Raw
$config = [regex]::Replace($config, "SERVICE_URL: '[^']*'", "SERVICE_URL: '$normalizedUrl'")
$config = [regex]::Replace($config, 'ENFORCED: (true|false)', 'ENFORCED: true')
Set-Content -LiteralPath $configPath -Value $config -Encoding utf8

& (Join-Path $taskRoot 'scratch\sync_assets.ps1')
Write-Output 'Device activation is enabled in the source and Android assets.'
Write-Output 'Build a new release APK from the android folder before distributing it.'
