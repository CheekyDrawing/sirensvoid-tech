"""Local TripoSG inference with stage offload and CPU marching cubes."""
import paths
import os
os.environ['HF_HUB_OFFLINE']='1'
import sys
sys.path.insert(0,str(paths.ROOT/'sg-packages'))
sys.path.insert(0,str(paths.ROOT/'vendor'/'TripoSG'))
import types
diso=types.ModuleType('diso')
class UnavailableDMC:
    def __init__(self,*a,**k):
        raise RuntimeError('This adapter uses CPU marching cubes, not DiffDMC.')
diso.DiffDMC=UnavailableDMC
sys.modules['diso']=diso
import argparse
import json
import time
import numpy as np
import torch
import trimesh
from PIL import Image, ImageOps
from triposg.pipelines.pipeline_triposg import TripoSGPipeline

def stage(message):
    print('STAGE: '+message,flush=True)

def run(input_path,output_path,steps=30,size_mm=100,remove_bg=True,largest=False):
    start=time.perf_counter()
    torch.set_num_threads(6)
    torch.cuda.reset_peak_memory_stats()
    folder=__import__('pathlib').Path(output_path)
    folder.mkdir(parents=True,exist_ok=True)
    stage('Preparing image')
    image=ImageOps.exif_transpose(Image.open(input_path)).convert('RGBA')
    image.thumbnail((1536,1536))
    if remove_bg and image.getextrema()[3][0]==255:
        import rembg
        image=rembg.remove(image,session=rembg.new_session('u2net',providers=['CPUExecutionProvider']))
    image.save(folder/'cutout.png')
    # Same transparent subject as the baseline; white background as used upstream.
    alpha=image.getchannel('A')
    bounds=alpha.getbbox()
    if not bounds:raise ValueError('Background removal left no visible object.')
    image=image.crop(bounds)
    side=max(image.size)
    canvas=Image.new('RGBA',(int(side/0.85),)*2,(255,255,255,255))
    canvas.alpha_composite(image,((canvas.width-image.width)//2,(canvas.height-image.height)//2))
    image=canvas.convert('RGB')
    image.save(folder/'prepared.png')
    stage('Loading TripoSG')
    pipe=TripoSGPipeline.from_pretrained(str(paths.ROOT/'models'/'TripoSG'),torch_dtype=torch.float16,local_files_only=True)
    pipe.model_cpu_offload_seq='image_encoder_dinov2->transformer->vae'
    pipe.enable_model_cpu_offload()
    decode=pipe.vae.decode
    decoded_queries=0
    decode_total=1
    last_percent=-1
    def decoded_chunk(module,inputs,output):
        nonlocal decoded_queries,last_percent
        decoded_queries+=inputs[1].shape[1]
        percent=min(100,int(decoded_queries/decode_total*20)*5)
        if percent!=last_percent:
            stage(f'Extracting detailed mesh · {percent}%')
            last_percent=percent
    pipe.vae.decoder.register_forward_hook(decoded_chunk)
    def bounded_decode(*args,**kwargs):
        nonlocal decode_total,decoded_queries,last_percent
        decode_total=kwargs['sampled_points'].shape[1]
        decoded_queries=0
        last_percent=-1
        kwargs.update(num_chunks=4096,to_cpu=True)
        return decode(*args,**kwargs)
    pipe.vae.decode=bounded_decode
    def progress(p,i,t,kw):
        if not torch.isfinite(kw['latents']).all():raise RuntimeError('Non-finite latent values on this GPU.')
        stage(f'Reconstructing shape · step {i+1} of {steps}')
        if i+1==steps:
            # Reuse the exact prediction for decoder/precision comparisons.
            # This is small tensor data on D:, not another model checkpoint.
            temporary=folder/'shape-latents.tmp'
            torch.save(kw['latents'].detach().cpu(),temporary)
            temporary.replace(folder/'shape-latents.pt')
            (folder/'shape-state.json').write_text(json.dumps(dict(engine='TripoSG',steps=steps,seed=42,num_tokens=int(kw['latents'].shape[1]),weights_revision='2c1c516d22d58db486a058d98d31bb6177344e06',dtype=str(kw['latents'].dtype)),indent=2))
            stage('Extracting detailed mesh')
        return kw
    stage('Reconstructing shape')
    with torch.inference_mode():
        result=pipe(image=image,num_inference_steps=steps,generator=torch.Generator(device='cuda').manual_seed(42),dense_octree_depth=8,hierarchical_octree_depth=8,use_flash_decoder=False,callback_on_step_end=progress)
    mesh=result.meshes[0]
    boundary=bool(np.any(mesh.vertices<=-1.005+1e-5) or np.any(mesh.vertices>=1.005-2.01/256-1e-5))
    raw_faces=len(mesh.faces)
    mesh.process(validate=True)
    source_components=len(mesh.split(only_watertight=False))
    if largest:mesh=max(mesh.split(only_watertight=False),key=lambda m:m.area)
    mesh.fix_normals()
    trimesh.repair.fill_holes(mesh)
    # TripoSG is Y-up; prepare a Z-up STL for the local printing workflow.
    mesh.apply_transform(trimesh.transformations.rotation_matrix(np.pi/2,[1,0,0]))
    mesh.apply_scale(size_mm/mesh.extents.max())
    mesh.apply_translation([-mesh.centroid[0],-mesh.centroid[1],-mesh.bounds[0,2]])
    stage('Exporting STL, OBJ and GLB')
    mesh.export(folder/'model.stl')
    mesh.export(folder/'model.obj')
    glb=mesh.copy();glb.apply_scale(.001);glb.export(folder/'model.glb',include_normals=True)
    report=dict(engine='TripoSG',steps=steps,resolution=256,size_mm=size_mm,elapsed_seconds=round(time.perf_counter()-start,2),gpu=torch.cuda.get_device_name(),peak_vram_mb=round(torch.cuda.max_memory_allocated()/1024**2),vertices=len(mesh.vertices),faces=len(mesh.faces),watertight=bool(mesh.is_watertight),positive_volume=bool(mesh.is_volume),winding_consistent=bool(mesh.is_winding_consistent),components=len(mesh.split(only_watertight=False)),source_components=source_components,dimensions_mm=mesh.extents.round(3).tolist(),boundary_clipped=boundary,notes=['Inspect wall thickness, supports and inferred surfaces in a slicer.','TripoSG output is untextured.'])
    report['invalid_or_duplicate_faces_removed']=raw_faces-len(result.meshes[0].faces)
    (folder/'report.json').write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2),flush=True)
    stage('Completed')

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('input');p.add_argument('output');p.add_argument('--steps',type=int,default=30);p.add_argument('--size',type=float,default=100);p.add_argument('--keep-background',action='store_true');p.add_argument('--largest',action='store_true');a=p.parse_args();run(a.input,a.output,a.steps,a.size,not a.keep_background,a.largest)
