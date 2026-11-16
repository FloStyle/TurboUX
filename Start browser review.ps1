$ErrorActionPreference='Stop'
$reviewExe=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'release/TurboUX/TurboUX.exe')).Path
$reviewData=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../TurboUX-data'))
$reviewPort=58813
$listeners=@(Get-NetTCPConnection -State Listen -LocalPort $reviewPort -ErrorAction SilentlyContinue)
if($listeners.Count -gt 0){
 foreach($listener in $listeners){
  $owner=Get-CimInstance Win32_Process -Filter ('ProcessId='+$listener.OwningProcess)
  if($owner.ExecutablePath -ne $reviewExe -or $owner.CommandLine -notmatch '--web'){throw 'Review port belongs to another process; nothing was stopped.'}
 }
 Write-Host 'Already running: http://127.0.0.1:58813/'
 return
}
$env:TURBOUI_APP_ROOT=Join-Path $PSScriptRoot 'release/TurboUX/app'
$env:TURBOUI_DATA_ROOT=$reviewData
$env:TURBOUI_PORT=[string]$reviewPort
$reviewLogs=Join-Path $PSScriptRoot '.runtime/consolidated-review'
New-Item -ItemType Directory -Path $reviewLogs -Force | Out-Null
$reviewProcess=Start-Process -FilePath $reviewExe -ArgumentList '--web' -WindowStyle Hidden -RedirectStandardOutput (Join-Path $reviewLogs 'host.stdout.log') -RedirectStandardError (Join-Path $reviewLogs 'host.stderr.log') -PassThru
$reviewProcess.Id | Set-Content -LiteralPath (Join-Path $reviewLogs 'host.pid')
Write-Host ('Review server PID '+$reviewProcess.Id+': http://127.0.0.1:58813/')
Write-Host ('Saved data: '+$reviewData)
