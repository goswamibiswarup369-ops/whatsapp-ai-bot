Write-Output '=== Node processes ==='
Get-CimInstance Win32_Process -Filter "name='node.exe'" | Select-Object ProcessId, ParentProcessId, CommandLine | Format-List

Write-Output '=== Session lockfile check ==='
$lock = 'c:\Users\goswa\OneDrive\Desktop\chat-Bot\Backend\session\session\lockfile'
if (Test-Path $lock) { Write-Output 'lockfile: EXISTS' } else { Write-Output 'lockfile: NOT FOUND' }

Write-Output '=== .env keys (values masked) ==='
$envPath = 'c:\Users\goswa\OneDrive\Desktop\chat-Bot\Backend\.env'
if (Test-Path $envPath) {
  Get-Content $envPath | ForEach-Object {
    if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=') {
      Write-Output ("{0}=<set>" -f $matches[1])
    } elseif ($_.Trim() -ne '') {
      Write-Output ('(line without key=value): ' + $_)
    }
  }
} else {
  Write-Output '.env: NOT FOUND'
}

Write-Output '=== whatsapp-web.js version ==='
$pkg = 'c:\Users\goswa\OneDrive\Desktop\chat-Bot\Backend\node_modules\whatsapp-web.js\package.json'
if (Test-Path $pkg) {
  $j = Get-Content $pkg -Raw | ConvertFrom-Json
  Write-Output ('version: ' + $j.version)
} else {
  Write-Output 'whatsapp-web.js NOT installed'
}

