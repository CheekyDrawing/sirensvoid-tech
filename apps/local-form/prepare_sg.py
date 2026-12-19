import paths
import hashlib
from huggingface_hub import snapshot_download

REVISION='2c1c516d22d58db486a058d98d31bb6177344e06'
HASHES={
    'image_encoder_dinov2/model.safetensors':'399fba97a95f22c36834418bc69373364a99af3a1153da1c0fb31db567c92e23',
    'transformer/diffusion_pytorch_model.safetensors':'9192b5923f7b605b394192809aa2ceb73bf0f4009674d8e3b999b45bb97d4bf2',
    'vae/diffusion_pytorch_model.safetensors':'a2e667c24927a5a35e5f19fcb4c75890e9399aa966b6db8131d7df733a750c8b',
}
if __name__=='__main__':
    folder=paths.ROOT/'models'/'TripoSG'
    snapshot_download('VAST-AI/TripoSG',revision=REVISION,local_dir=folder,max_workers=3)
    for name,expected in HASHES.items():
        digest=hashlib.sha256()
        with (folder/name).open('rb') as stream:
            for data in iter(lambda:stream.read(8*1024*1024),b''):digest.update(data)
        if digest.hexdigest()!=expected:raise RuntimeError(f'Checkpoint checksum mismatch: {name}')
        print(f'Verified {name}',flush=True)
