$ErrorActionPreference = 'Stop'
$dataRoot = if ($env:LOCAL3D_HOME) { $env:LOCAL3D_HOME } else { 'D:\DevData\Local3D' }
$pythonPath = "$dataRoot\venv\Scripts\python.exe"
if (!(Test-Path -LiteralPath $pythonPath)) { throw 'Run Setup-Local-3D.ps1 first.' }
$env:TEMP = "$dataRoot\temp"
$env:TMP = $env:TEMP
$env:PIP_CACHE_DIR = "$dataRoot\cache\pip"
if (!(Test-Path -LiteralPath "$dataRoot\vendor\TripoSG\triposg")) {
    git clone https://github.com/VAST-AI-Research/TripoSG.git "$dataRoot\vendor\TripoSG"
    if ($LASTEXITCODE -ne 0) { throw 'TripoSG source download failed.' }
    git -C "$dataRoot\vendor\TripoSG" checkout fc5c40990181e2a756c4e0b1c2f4d6b5202faf8c
}
& $pythonPath -m pip install --target "$dataRoot\sg-packages" --upgrade --no-deps -r "$PSScriptRoot\sg-requirements.txt"
if ($LASTEXITCODE -ne 0) { throw 'Detailed engine dependencies failed.' }
& $pythonPath "$PSScriptRoot\prepare_sg.py"
if ($LASTEXITCODE -ne 0) { throw 'Detailed model verification failed.' }
& $pythonPath "$PSScriptRoot\generate_sg.py" "$dataRoot\vendor\TripoSR\examples\poly_fox.png" "$dataRoot\experiments\setup-sg-test"
if ($LASTEXITCODE -ne 0) { throw 'Detailed generation test failed. The fast engine remains available.' }
Copy-Item -LiteralPath "$dataRoot\experiments\setup-sg-test\report.json" -Destination "$dataRoot\sg-ready.json"
Write-Host 'Detailed engine passed its generation test. Refresh Local Form.'
