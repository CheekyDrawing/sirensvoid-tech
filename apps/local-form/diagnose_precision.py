"""Small decoder comparison; does not rerun image reconstruction or change app settings."""
import paths
if __name__=='__main__':
    print('Starting isolated decoder probe; loading Python libraries first',flush=True)
import os
os.environ['HF_HUB_OFFLINE']='1'
import sys
sys.path.insert(0,str(paths.ROOT/'sg-packages'))
sys.path.insert(0,str(paths.ROOT/'vendor'/'TripoSG'))
import json
import time
import torch
from triposg.models.autoencoders import TripoSGVAEModel

if __name__=='__main__':
    torch.set_num_threads(6)
    print('Loading only the geometry decoder for a small precision test',flush=True)
    vae=TripoSGVAEModel.from_pretrained(str(paths.ROOT/'models'/'TripoSG'/'vae'),torch_dtype=torch.float32,local_files_only=True).eval()
    generator=torch.Generator().manual_seed(123)
    latents=torch.randn((1,2048,64),generator=generator)
    points=(torch.rand((1,8192,3),generator=generator)*2-1)
    results={}
    values={}
    for name,dtype in [('fp16',torch.float16),('fp32',torch.float32)]:
        vae.to(device='cuda',dtype=dtype)
        torch.cuda.empty_cache()
        torch.cuda.reset_peak_memory_stats()
        torch.cuda.synchronize()
        started=time.perf_counter()
        with torch.inference_mode():
            output=vae.decode(latents.to(device='cuda',dtype=dtype),sampled_points=points.to(device='cuda',dtype=dtype),num_chunks=4096,to_cpu=True).sample.float()
        torch.cuda.synchronize()
        values[name]=output
        results[name]={'seconds':round(time.perf_counter()-started,3),'finite':bool(torch.isfinite(output).all()),'min':float(output.min()),'max':float(output.max()),'peak_mb':round(torch.cuda.max_memory_allocated()/1024**2)}
        print(name,json.dumps(results[name]),flush=True)
        vae.to('cpu')
    difference=(values['fp16']-values['fp32']).abs()
    results['comparison']={'mean_absolute_error':float(difference.mean()),'max_absolute_error':float(difference.max()),'sign_disagreement_fraction':float(((values['fp16']>0)!=(values['fp32']>0)).float().mean()),'scope':'Random latent arithmetic probe; FP32 uses weights rounded through FP16. This is not a full-precision weight or generated-object quality comparison.'}
    target=paths.ROOT/'experiments'/'precision-probe.json'
    target.parent.mkdir(parents=True,exist_ok=True)
    target.write_text(json.dumps(results,indent=2))
    print(json.dumps(results['comparison']),flush=True)
