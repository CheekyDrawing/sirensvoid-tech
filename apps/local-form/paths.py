import os
from pathlib import Path

ROOT = Path(os.environ.get('LOCAL3D_HOME', r'D:\DevData\Local3D'))
for key, folder in {'HF_HOME':'cache/huggingface', 'U2NET_HOME':'cache/rembg', 'TORCH_HOME':'cache/torch', 'TEMP':'temp', 'TMP':'temp', 'PIP_CACHE_DIR':'cache/pip'}.items():
    path = ROOT / folder
    path.mkdir(parents=True, exist_ok=True)
    os.environ[key] = str(path)
os.environ['HF_HUB_DISABLE_SYMLINKS_WARNING'] = '1'
os.environ['PYTHONIOENCODING'] = 'utf-8'
OUTPUTS = ROOT / 'outputs'
OUTPUTS.mkdir(parents=True, exist_ok=True)
VENDOR = ROOT / 'vendor' / 'TripoSR'
