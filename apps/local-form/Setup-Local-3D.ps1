$ErrorActionPreference = 'Stop'
$dataRoot = if ($env:LOCAL3D_HOME) { $env:LOCAL3D_HOME } else { 'D:\DevData\Local3D' }
New-Item -ItemType Directory -Force "$dataRoot\temp", "$dataRoot\cache\pip", "$dataRoot\vendor" | Out-Null
$env:TEMP = "$dataRoot\temp"
$env:TMP = $env:TEMP
$env:PIP_CACHE_DIR = "$dataRoot\cache\pip"
$pythonPath = "$dataRoot\venv\Scripts\python.exe"
if (!(Test-Path -LiteralPath $pythonPath)) {
    py -3.10 -m venv "$dataRoot\venv"
    if ($LASTEXITCODE -ne 0) { throw 'Python 3.10 is required.' }
}
if (!(Test-Path -LiteralPath "$dataRoot\vendor\TripoSR\tsr")) {
    git clone https://github.com/VAST-AI-Research/TripoSR.git "$dataRoot\vendor\TripoSR"
    if ($LASTEXITCODE -ne 0) { throw 'TripoSR download failed.' }
    git -C "$dataRoot\vendor\TripoSR" checkout 107cefdc244c39106fa830359024f6a2f1c78871
}
& $pythonPath -m pip install --upgrade pip
if ($LASTEXITCODE -ne 0) { throw 'pip update failed.' }
& $pythonPath -m pip install torch==2.5.1 torchvision==0.20.1 numpy==1.26.4 Pillow==10.4.0 --index-url https://download.pytorch.org/whl/cu121 --extra-index-url https://pypi.org/simple
if ($LASTEXITCODE -ne 0) { throw 'PyTorch installation failed.' }
& $pythonPath -m pip install -r "$PSScriptRoot\requirements-lock.txt"
if ($LASTEXITCODE -ne 0) { throw 'Dependencies failed.' }
& $pythonPath "$PSScriptRoot\prepare.py"
if ($LASTEXITCODE -ne 0) { throw 'Model preparation failed.' }
& $pythonPath -c "import torch; print(torch.cuda.get_device_name()); print('CUDA ready:', torch.cuda.is_available())"
if ($LASTEXITCODE -ne 0) { throw 'GPU check failed.' }
Write-Host 'Ready. Open Start Local 3D.cmd.'
