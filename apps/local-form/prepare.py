"""Fetch public weights and local viewer modules once. No inference API."""
import paths
import hashlib
import shutil
import urllib.request
from pathlib import Path
from huggingface_hub import hf_hub_download

if __name__=='__main__':
    for file in ['config.yaml','model.ckpt']:
        target_model=paths.ROOT/'models'/'TripoSR'/file
        if not target_model.is_file():
            print(f'Downloading TripoSR/{file}',flush=True)
            hf_hub_download(repo_id='stabilityai/TripoSR',filename=file,local_dir=target_model.parent)
    checkpoint=paths.ROOT/'models'/'TripoSR'/'model.ckpt'
    digest=hashlib.sha256()
    with checkpoint.open('rb') as stream:
        for chunk in iter(lambda:stream.read(8*1024*1024),b''):
            digest.update(chunk)
    if digest.hexdigest()!='429e2c6b22a0923967459de24d67f05962b235f79cde6b032aa7ed2ffcd970ee':
        raise RuntimeError('TripoSR checkpoint checksum does not match the official release.')
    hf_hub_download(repo_id='facebook/dino-vitb16',filename='config.json')
    import rembg
    rembg.new_session('u2net', providers=['CPUExecutionProvider'])
    # Vendored browser code keeps the viewer working offline after setup.
    target=paths.ROOT/'viewer'
    target.mkdir(parents=True,exist_ok=True)
    for source,file in [('build/three.module.js','three.module.js'),('examples/jsm/controls/OrbitControls.js','OrbitControls.js'),('examples/jsm/loaders/GLTFLoader.js','GLTFLoader.js'),('examples/jsm/utils/BufferGeometryUtils.js','BufferGeometryUtils.js'),('LICENSE','LICENSE-three.txt')]:
        destination=target/file
        urllib.request.urlretrieve('https://unpkg.com/three@0.169.0/'+source,destination)
        if file=='GLTFLoader.js':
            destination.write_text(destination.read_text().replace('../utils/BufferGeometryUtils.js','./BufferGeometryUtils.js'))
    print('Public models and offline viewer are ready.',flush=True)
