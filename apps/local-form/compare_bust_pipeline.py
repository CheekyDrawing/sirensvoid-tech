"""Controlled same-image, same-latent decoder and implementation comparison."""
import paths
import os
os.environ['HF_HUB_OFFLINE']='1'
import sys
sys.path.insert(0,str(paths.ROOT/'sg-packages'))
sys.path.insert(0,str(paths.ROOT/'vendor'/'3dgen-consumer'))
import gc
import json
import time
import numpy as np
import torch
import trimesh
from PIL import Image
from skimage.measure import marching_cubes
from stages.triposg.pipeline import TripoSG

ROOT=paths.ROOT/'experiments'/'bust-recovery'
ROOT.mkdir(parents=True,exist_ok=True)
def stage(text):print('STAGE: '+text,flush=True)
def save_mesh(vertices,faces,destination):
    mesh=trimesh.Trimesh(vertices=vertices,faces=faces,process=True)
    raw_faces=len(mesh.faces)
    mesh.process(validate=True);mesh.fix_normals()
    mesh.apply_transform(trimesh.transformations.rotation_matrix(np.pi/2,[1,0,0]))
    mesh.apply_scale(100/mesh.extents.max())
    mesh.apply_translation([-mesh.centroid[0],-mesh.centroid[1],-mesh.bounds[0,2]])
    mesh.export(destination.with_suffix('.stl'))
    glb=mesh.copy();glb.apply_scale(.001);glb.export(destination.with_suffix('.glb'),include_normals=True)
    return dict(vertices=len(mesh.vertices),faces=len(mesh.faces),components=len(mesh.split(only_watertight=False)),watertight=bool(mesh.is_watertight),positive_volume=bool(mesh.is_volume),dimensions_mm=mesh.extents.tolist(),invalid_faces_removed=raw_faces-len(mesh.faces))

def decode_grid(impl,latents,dtype,resolution=128):
    impl.dtype=dtype
    stage(f'Loading {dtype} reference decoder')
    vae=impl._vae()
    started=time.perf_counter()
    field=np.empty(resolution**3,dtype=np.float32)
    torch.cuda.reset_peak_memory_stats()
    with torch.inference_mode():
        tokens=vae.decoder.tokens(latents.to('cuda',dtype),vae.post_quant)
        kv=vae.decoder.blocks[-1].attn2.project_kv(tokens)
        del tokens
        for offset in range(0,field.size,8192):
            idx=np.arange(offset,min(offset+8192,field.size))
            coords=np.stack([idx//resolution**2,(idx//resolution)%resolution,idx%resolution],axis=-1)
            points=torch.from_numpy(coords.astype(np.float32)/(resolution-1)*2.01-1.005).to('cuda')
            out=vae.decoder.query(kv,points[None].to(dtype))[0,:,0].float().cpu().numpy()
            if not np.isfinite(out).all():raise RuntimeError('Non-finite signed distances')
            field[offset:offset+len(idx)]=out
            if offset%(8192*16)==0:stage(f'{dtype} sampling {int(offset/field.size*100)}%')
    peak=round(torch.cuda.max_memory_allocated()/1024**2)
    del kv,vae;gc.collect();torch.cuda.empty_cache()
    field=field.reshape((resolution,)*3)
    tag='fp32' if dtype==torch.float32 else 'fp16'
    np.save(ROOT/f'{tag}-{resolution}-sdf.npy',field)
    v,f,_,_=marching_cubes(field,0,allow_degenerate=False)
    v=v/(resolution-1)*2.01-1.005
    report=save_mesh(v,f,ROOT/f'{tag}-{resolution}')
    report.update(seconds=round(time.perf_counter()-started,2),peak_mb=peak,resolution=resolution,dtype=tag)
    stage(json.dumps(report))
    return report

if __name__=='__main__':
    torch.set_num_threads(6)
    impl=TripoSG(str(paths.ROOT/'models'/'TripoSG'),dtype=torch.float16)
    latent_path=ROOT/'comparison-latents.pt'
    if not latent_path.is_file():
        stage('Encoding exact prepared bust image with alternative implementation')
        image=Image.open(ROOT/'prepared.png').convert('RGB')
        emb=impl.encode_image(image)
        torch.save(emb.cpu(),ROOT/'comparison-image-embedding.pt')
        stage('Sampling same seed and 30 steps; preserving intermediate data')
        factory=impl._dit
        def instrumented():
            model=factory();counter=[0]
            def hook(module,inputs,output):
                counter[0]+=1
                stage(f'Alternative reconstruction step {counter[0]} of 30')
                if counter[0]==1:
                    torch.save({'inputs':[x.detach().cpu() for x in inputs],'output':output.detach().cpu()},ROOT/'reference-first-step.pt')
            model.register_forward_hook(hook)
            return model
        impl._dit=instrumented
        latents=impl.sample(emb,seed=42,steps=30,guidance=7)
        torch.save(latents.cpu(),latent_path)
        del emb,latents;gc.collect();torch.cuda.empty_cache()
    latents=torch.load(latent_path,map_location='cpu',weights_only=True)
    reports={}
    for tag,dtype in [('fp16',torch.float16),('fp32',torch.float32)]:
        reports[tag]=decode_grid(impl,latents,dtype)
        (ROOT/'decoder-comparison.json').write_text(json.dumps(reports,indent=2))
    a=np.load(ROOT/'fp16-128-sdf.npy');b=np.load(ROOT/'fp32-128-sdf.npy')
    reports['field_difference']=dict(mean_absolute_error=float(np.abs(a-b).mean()),max_absolute_error=float(np.abs(a-b).max()),sign_disagreement=float(np.mean((a>0)!=(b>0))))
    (ROOT/'decoder-comparison.json').write_text(json.dumps(reports,indent=2))
    stage('Controlled decoder comparison complete')
