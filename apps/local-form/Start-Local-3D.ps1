$ErrorActionPreference = 'Stop'
$appRoot = $PSScriptRoot
$dataRoot = if ($env:LOCAL3D_HOME) { $env:LOCAL3D_HOME } else { 'D:\DevData\Local3D' }
$pythonPath = Join-Path $dataRoot 'venv\Scripts\python.exe'
if (!(Test-Path -LiteralPath $pythonPath)) { throw 'Run Setup-Local-3D.ps1 first.' }
$existing = Get-NetTCPConnection -LocalPort 7865 -State Listen -ErrorAction SilentlyContinue
if ($existing) {
    $health = Invoke-RestMethod 'http://127.0.0.1:7865/api/health' -TimeoutSec 5
    if ($health.app -ne 'local-form') { throw 'Port 7865 is used by another application.' }
}
if (!$existing) {
    Start-Process -FilePath $pythonPath -ArgumentList @('"' + (Join-Path $appRoot 'app.py') + '"') -WorkingDirectory $appRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $dataRoot 'server.log') -RedirectStandardError (Join-Path $dataRoot 'server-error.log')
}
$ready = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try {
        $health = Invoke-RestMethod 'http://127.0.0.1:7865/api/health' -TimeoutSec 2
        if ($health.app -eq 'local-form') { $ready = $true; break }
    } catch { Start-Sleep -Milliseconds 500 }
}
if (!$ready) { throw 'The local server did not start. See D:\DevData\Local3D\server-error.log.' }
Start-Process 'http://127.0.0.1:7865'
