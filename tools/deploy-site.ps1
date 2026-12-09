# Puts the current site code on unclemikecandoit.com (the "unclemike-site" Worker).
# Your products, photos, orders and Studio settings are stored separately and are NOT changed.
# If this laptop isn't signed in to Cloudflare yet, the sign-in page opens in Google Chrome.
param([switch]$Yes)
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
Set-Location (Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'public-branch')
New-Item -ItemType Directory -Force .local | Out-Null
Remove-Item .local\deploy-*.txt, .local\login-*.txt, .local\whoami.log -ErrorAction SilentlyContinue
Write-Host "`nThis updates the LIVE website code at unclemikecandoit.com." -ForegroundColor Yellow
if (-not $Yes) { $answer = Read-Host "Type YES to continue"; if ($answer -ne 'YES') { Write-Host "Cancelled. Nothing was changed."; exit } }
"step=checking-login" | Out-File .local\deploy-status.txt -Encoding ascii

npx --yes wrangler@4 whoami *> .local\whoami.log
if (-not (Select-String -Path .local\whoami.log -Pattern 'associated with the email' -Quiet)) {
  "step=waiting-for-authorize" | Out-File .local\deploy-status.txt -Encoding ascii
  Write-Host "`nOpening Cloudflare in Google Chrome - click Authorize there." -ForegroundColor Yellow
  $login = Start-Process cmd -ArgumentList '/c', 'npx --yes wrangler@4 login --browser=false > .local\login-url.txt 2>&1' -NoNewWindow -PassThru
  $url = $null
  for ($i = 0; $i -lt 90 -and -not $url; $i++) {
    Start-Sleep -Seconds 1
    if (Test-Path .local\login-url.txt) {
      $m = Select-String -Path .local\login-url.txt -Pattern 'https://dash\.cloudflare\.com/oauth2/auth\S+' | Select-Object -First 1
      if ($m) { $url = $m.Matches[0].Value }
    }
  }
  $chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($url -and $chrome) { Start-Process $chrome -ArgumentList $url } elseif ($url) { Start-Process $url }
  $login.WaitForExit()
  npx --yes wrangler@4 whoami *> .local\whoami.log
  if (-not (Select-String -Path .local\whoami.log -Pattern 'associated with the email' -Quiet)) {
    "step=login-failed" | Out-File .local\deploy-status.txt -Encoding ascii
    Write-Host "`nCloudflare sign-in didn't finish. Nothing was changed. Tell Claude." -ForegroundColor Red
    Start-Sleep -Seconds 15; exit 1
  }
}

"step=deploying" | Out-File .local\deploy-status.txt -Encoding ascii
Write-Host "`nUpdating the live site..." -ForegroundColor Cyan
cmd /c "npx --yes wrangler@4 deploy -c wrangler.site.jsonc -e production > .local\deploy-output.txt 2>&1"
$code = $LASTEXITCODE
Get-Content .local\deploy-output.txt
if ($code -eq 0) { "step=done" | Out-File .local\deploy-status.txt -Encoding ascii; Write-Host "`nDone! The new code is live." -ForegroundColor Green }
else { "step=deploy-failed" | Out-File .local\deploy-status.txt -Encoding ascii; Write-Host "`nSomething went wrong - tell Claude." -ForegroundColor Red }
if (-not $Yes) { Read-Host "Press Enter to close" } else { Start-Sleep -Seconds 15 }
