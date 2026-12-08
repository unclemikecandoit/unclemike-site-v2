# Puts the current site code on unclemikecandoit.com (the "unclemike-site" Worker).
# Your products, photos, orders and Studio settings are stored separately and are NOT changed.
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
Set-Location (Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'public-branch')
Write-Host "`nThis updates the LIVE website code at unclemikecandoit.com." -ForegroundColor Yellow
$answer = Read-Host "Type YES to continue"
if ($answer -ne 'YES') { Write-Host "Cancelled. Nothing was changed."; exit }
Write-Host "`nUpdating the live site... (if Cloudflare asks you to log in, approve it in your browser)`n" -ForegroundColor Cyan
npx --yes wrangler@4 deploy -c wrangler.site.jsonc -e production
if ($LASTEXITCODE -eq 0) { Write-Host "`nDone! The new code is live. Go back to Claude and say 'deployed'." -ForegroundColor Green }
else { Write-Host "`nSomething went wrong - copy the message above and send it to Claude." -ForegroundColor Red }
Read-Host "Press Enter to close"
