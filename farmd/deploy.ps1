# deploy.ps1 -- DafHaoYu Farm one-step rebuild (run after DSH restart)
# Usage: powershell -ExecutionPolicy Bypass -File deploy.ps1
# Steps: 1) check source tree  2) node build.js  3) node --check  4) print summary
# Note: cordis_define + cordis_run are session tools executed by the agent after approval;
#       this script makes the "source -> artifact" step repeatable and verifiable.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location $root

Write-Host '== 1) check source tree =='
$hostFiles = @('host\0-apply-open.js','host\1-sampler.js','host\2-weather.js','host\3-store.js','host\4-pages.js','host\5-behavior.js','host\6-routes.js','host\7-apply-close.js','client\index.js','build.js')
foreach ($f in $hostFiles) { if (-not (Test-Path $f)) { Write-Host "missing: $f" -ForegroundColor Red; exit 1 } }
Write-Host '   source tree OK'

Write-Host '== 2) build =='
node build.js
if ($LASTEXITCODE -ne 0) { Write-Host 'build.js failed' -ForegroundColor Red; exit 1 }

Write-Host '== 3) syntax check =='
$h = Get-Content -Raw -Encoding UTF8 "$root\build\host.js"
$c = Get-Content -Raw -Encoding UTF8 "$root\build\client.js"
Set-Content -Path "$root\build\_check.js" -Value "(function(){`n$h`n})();" -Encoding UTF8
Set-Content -Path "$root\build\_checkc.js" -Value "(function(){`n$c`n})();" -Encoding UTF8
node --check "$root\build\_check.js"; if ($LASTEXITCODE -ne 0) { Write-Host 'host syntax error' -ForegroundColor Red; exit 1 }
node --check "$root\build\_checkc.js"; if ($LASTEXITCODE -ne 0) { Write-Host 'client syntax error' -ForegroundColor Red; exit 1 }
Write-Host '   host/client syntax OK'

Write-Host '== 4) artifacts =='
Write-Host ("   host   : $root\build\host.js   ({0} bytes)" -f (Get-Item "$root\build\host.js").Length)
Write-Host ("   client : $root\build\client.js ({0} bytes)" -f (Get-Item "$root\build\client.js").Length)
Write-Host ''
Write-Host 'build done. Next: feed build\host.js / build\client.js into cordis_define (kind:new, idPrefix=farmd) then cordis_run.'
