param([switch]$Inspect)
$ErrorActionPreference='Stop'
$launchExe=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'release/TurboUX/TurboUX.exe')).Path
$launchData=if($env:TURBOUI_DATA_ROOT){[IO.Path]::GetFullPath($env:TURBOUI_DATA_ROOT)}else{[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../TurboUX-data'))}
$launchUrl='http://127.0.0.1:58813/'
$verified=$false
try {
 $listeners=@(Get-NetTCPConnection -State Listen -LocalPort 58813 -ErrorAction SilentlyContinue)
 if($listeners.Count -eq 1){
  $owner=Get-CimInstance Win32_Process -Filter ('ProcessId='+$listeners[0].OwningProcess)
  if($owner.ExecutablePath -eq $launchExe -and $owner.CommandLine -match '--web'){
   $keyPath=Join-Path $launchData 'access.key'
   if(Test-Path -LiteralPath $keyPath){
    $launchKey=[IO.File]::ReadAllText($keyPath).Trim()
    $body=@{jsonrpc='2.0';id=1;method='initialize';params=@{protocolVersion='2025-11-25';capabilities=@{};clientInfo=@{name='turboux-canonical-launcher';version='1'}}} | ConvertTo-Json -Depth 5 -Compress
    $reply=Invoke-WebRequest -Uri ($launchUrl+'mcp') -Method Post -Headers @{Authorization=('Bearer '+$launchKey);Accept='application/json, text/event-stream'} -ContentType 'application/json' -Body $body -TimeoutSec 3
    $verified=$reply.StatusCode -eq 200 -and $reply.Content -match '"serverInfo"' -and $reply.Content -notmatch '"error"'
   }
  }
 }
} catch { $verified=$false } finally { $launchKey=$null }
if($verified){
 if($Inspect){[pscustomobject]@{Mode='existing-verified-browser';URL=$launchUrl;Executable=$launchExe;Data=$launchData};return}
 Start-Process $launchUrl
 return
}
if($Inspect){[pscustomobject]@{Mode='native';Executable=$launchExe;Data=$launchData};return}
$env:TURBOUI_APP_ROOT=Join-Path $PSScriptRoot 'release/TurboUX/app'
$env:TURBOUI_DATA_ROOT=$launchData
Start-Process -FilePath $launchExe -WindowStyle Hidden
