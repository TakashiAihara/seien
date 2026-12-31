# Installs seien, patches it, and checks the result. Changes the machine it runs on; meant for CI.
$ErrorActionPreference = "Stop"

function Assert($condition, $message) {
  if (-not $condition) { throw $message }
  Write-Host "ok: $message"
}

function Hash($file) { (Get-FileHash $file).Hash }

# Not -Wait, which would also wait for the seien that the patch starts.
function Patch {
  $process = Start-Process dist/seien-patch.exe -ArgumentList "/S" -PassThru
  $null = $process.Handle # Without this, the exit code is lost.
  if (-not $process.WaitForExit(60000)) { throw "the patch did not finish within a minute" }
  $process.ExitCode
}

$installed = "$env:LOCALAPPDATA\Programs\seien"
$asar = "$installed\resources\app.asar"
$new = Hash "dist/win-unpacked/resources/app.asar"

Assert ((Patch) -eq 2) "refuses when seien is not installed"

Start-Process (Get-Item "dist/seien Setup *.exe").FullName -ArgumentList "/S" -Wait
Assert ((Hash $asar) -eq $new) "the full installer put seien where the patch looks for it"

# An older version, running.
Get-Process seien -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 1
Add-Content -Path $asar -Value "older"
$old = Hash $asar
Start-Process "$installed\seien.exe"
Start-Sleep 5
$before = (Get-Process seien).Id
Assert ($before.Count -gt 0) "the older seien runs"

Assert ((Patch) -eq 0) "the patch succeeds"
Assert ((Hash $asar) -eq $new) "the code is the new one"
Assert ((Hash "$asar.old") -eq $old) "the old code is kept"
Start-Sleep 5
$after = (Get-Process seien).Id
Assert ($after.Count -gt 0) "seien runs again"
Assert (-not ($after | Where-Object { $before -contains $_ })) "the older seien was closed"

# Another version of Electron.
Get-Process seien | Stop-Process -Force
Start-Sleep 1
Add-Content -Path "$installed\v8_context_snapshot.bin" -Value "other"
Add-Content -Path $asar -Value "older"
$old = Hash $asar
Assert ((Patch) -eq 2) "refuses another version of Electron"
Assert ((Hash $asar) -eq $old) "and changes nothing"
