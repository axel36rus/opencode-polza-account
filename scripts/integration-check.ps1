param(
  [string]$Cli = "$env:APPDATA\rune-opencode.stable\cli\2.6.7-x64-28499b3e75ea\opencode-cli.exe",
  [int]$Port = 43124,
  [string]$PluginDir = (Split-Path $PSScriptRoot -Parent)
)

$ErrorActionPreference = 'Stop'
$tmp = Join-Path $env:TEMP 'opencode\polza-integration-check'
if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force $tmp, "$tmp\config\opencode", "$tmp\data" | Out-Null
@"
{
  "`$schema": "https://opencode.ai/config.json",
  "plugins": ["$($PluginDir -replace '\\','/')"]
}
"@ | Set-Content -Encoding UTF8 "$tmp\opencode.jsonc"

$env:XDG_CONFIG_HOME = "$tmp\config"
$env:XDG_DATA_HOME = "$tmp\data"
$env:OPENCODE_DB = "$tmp\test.db"

$proc = Start-Process -FilePath $Cli -ArgumentList 'serve', '--hostname', '127.0.0.1', '--port', "$Port" -WorkingDirectory $tmp `
  -RedirectStandardOutput "$tmp\server.out.log" -RedirectStandardError "$tmp\server.err.log" -WindowStyle Hidden -PassThru
try {
  $password = $null
  for ($i = 0; $i -lt 120; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Path "$tmp\server.out.log") {
      $m = [regex]::Match((Get-Content "$tmp\server.out.log" -Raw), 'server password (\S+)')
      if ($m.Success) { $password = $m.Groups[1].Value; break }
    }
  }
  if (-not $password) { throw 'server password not found in output' }
  $auth = @{ Authorization = 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("opencode:$password")) }
  $base = "http://127.0.0.1:$Port"

  $polza = $null
  for ($i = 0; $i -lt 80; $i++) {
    Start-Sleep -Milliseconds 500
    $r = Invoke-WebRequest -Uri "$base/api/integration" -Headers $auth -SkipHttpErrorCheck -TimeoutSec 10
    if ($r.StatusCode -eq 200) {
      $polza = ($r.Content | ConvertFrom-Json).data | Where-Object { $_.id -eq 'polza' }
      if ($polza) { break }
    }
  }
  if (-not $polza) { throw 'polza integration was not registered' }
  $methods = ($polza.methods | ForEach-Object { $_.type }) -join ','
  if ($methods -ne 'oauth,key') { throw "unexpected methods: $methods" }
  Write-Output "integration ok: $($polza.name) [$methods]"

  $connect = Invoke-WebRequest -Uri "$base/api/integration/polza/connect/key" -Method Post -Headers $auth -ContentType 'application/json' `
    -Body '{"key":"test-key-for-provider-check","label":"Test"}' -SkipHttpErrorCheck -TimeoutSec 20
  if ($connect.StatusCode -ne 204) { throw "connect key failed: $($connect.StatusCode)" }

  $providers = (Invoke-WebRequest -Uri "$base/api/provider" -Headers $auth -SkipHttpErrorCheck -TimeoutSec 20).Content | ConvertFrom-Json
  $provider = $providers.data | Where-Object { $_.id -eq 'polza' }
  if (-not $provider) { throw 'polza provider is not available after connecting a key' }
  if ($provider.package -ne '@opencode/ai/providers/openai-compatible') { throw "unexpected package: $($provider.package)" }
  if ($provider.settings.baseURL -ne 'https://polza.ai/api/v1') { throw "unexpected baseURL: $($provider.settings.baseURL)" }
  Write-Output "provider ok: $($provider.name) -> $($provider.settings.baseURL)"

  $models = @()
  for ($i = 0; $i -lt 40; $i++) {
    $models = ((Invoke-WebRequest -Uri "$base/api/model" -Headers $auth -SkipHttpErrorCheck -TimeoutSec 20).Content | ConvertFrom-Json).data |
      Where-Object { $_.providerID -eq 'polza' }
    if ($models.Count -ge 200) { break }
    Start-Sleep -Milliseconds 500
  }
  if ($models.Count -lt 200) { throw "expected >= 200 polza models, got $($models.Count)" }
  $deepseek = $models | Where-Object { $_.id -eq 'deepseek/deepseek-v4.1-flash-1214' }
  if (-not $deepseek) { throw 'deepseek model missing' }
  if (-not ($deepseek.variants | Where-Object { $_.id -eq 'high' -and $_.body.reasoning.effort -eq 'high' })) { throw 'reasoning variant is not mapped to body.reasoning.effort' }
  if (-not $deepseek.capabilities.tools) { throw 'tools capability missing' }
  Write-Output "models ok: $($models.Count), reasoning variants and tools mapped"

  function Rpc([string]$Method, $InputObject) {
    $body = @{ input = $InputObject } | ConvertTo-Json -Depth 6 -Compress
    return Invoke-WebRequest -Uri "$base/api/rpc/opencode-polza-account/$Method" -Method Post -Headers $auth -ContentType 'application/json' `
      -Body $body -SkipHttpErrorCheck -TimeoutSec 30
  }

  $account = ((Rpc 'account' @{ fresh = $true }).Content | ConvertFrom-Json).output
  if (-not $account.connected) { throw 'account RPC must report the connected test key' }
  if ($account.source -ne 'key') { throw "unexpected account source: $($account.source)" }
  if (-not $account.error) { throw 'a fake key must produce an authorization error from Polza' }
  Write-Output "account rpc ok: connected via $($account.source), error path works"

  $start = ((Rpc 'connectStart' @{}).Content | ConvertFrom-Json).output
  if ($start.mode -ne 'auto' -or -not $start.paste) { throw 'oauth attempt must be auto with paste fallback' }
  $url = [uri]$start.url
  $query = [System.Web.HttpUtility]::ParseQueryString($url.Query)
  if (-not $query['callback_url'].StartsWith('http://127.0.0.1:') -or -not $query['callback_url'].EndsWith('/callback')) { throw "bad callback_url: $($query['callback_url'])" }
  $status = ((Rpc 'connectStatus' @{ attemptID = $start.attemptID }).Content | ConvertFrom-Json).output
  if ($status.status -ne 'pending') { throw "unexpected oauth status: $($status.status)" }
  $bad = ((Rpc 'connectComplete' @{ attemptID = $start.attemptID; code = 'http://127.0.0.1:1/callback?code=x&state=wrong' }).Content | ConvertFrom-Json).output
  if ($bad.ok) { throw 'wrong state must be rejected' }
  $cancel = ((Rpc 'connectCancel' @{ attemptID = $start.attemptID }).Content | ConvertFrom-Json).output
  if (-not $cancel.ok) { throw 'oauth cancel failed' }
  Write-Output 'oauth rpc ok: loopback url, paste validation, cancel'

  Write-Output 'INTEGRATION CHECK PASSED'
}
finally {
  if ($proc -and -not $proc.HasExited) {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    Write-Output "stopped isolated test server pid $($proc.Id)"
  }
}
