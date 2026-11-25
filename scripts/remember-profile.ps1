param([Parameter(Mandatory)][string]$ApplicationDirectory, [string]$ProfileName)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'local-profile.ps1')
if (-not [IO.Path]::IsPathRooted($ApplicationDirectory)) { $ApplicationDirectory = Join-Path $projectRoot $ApplicationDirectory }
Save-LocalProfileSource $projectRoot $ApplicationDirectory $ProfileName
$which = if ($ProfileName) { "profile '$ProfileName'" } else { 'profile' }
Write-Output "Local $which remembered. Future local builds$(if ($ProfileName) { " with -ProfileName $ProfileName" }) will reuse its data and encrypted credentials; shipping ZIPs stay clean."
