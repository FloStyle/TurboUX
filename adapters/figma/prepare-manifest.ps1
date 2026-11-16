param([Parameter(Mandatory=$true)][string]$PluginId)
$ErrorActionPreference='Stop'
if($PluginId -notmatch '^\d{8,30}$'){throw 'Pass the numeric ID assigned by Figma when creating your development plugin.'}
$manifest=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'manifest.json') -Raw | ConvertFrom-Json
$manifest | Add-Member -NotePropertyName id -NotePropertyValue $PluginId -Force
$manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'manifest.local.json') -Encoding utf8
Write-Output 'Import manifest.local.json from Figma development plugins. Original template and application are unchanged.'
