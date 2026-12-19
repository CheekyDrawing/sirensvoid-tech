"""Isolated local inference. CPU marching cubes avoids a Windows CUDA compiler."""
import paths
import os
os.environ['HF_HUB_OFFLINE'] = '1'
import argparse
import gc
import json
import sys
import time
import types
from pathlib import Path

import numpy as np
import torch
import trimesh
from PIL import Image, ImageOps
from skimage.measure import marching_cubes

# TSR imports torchmcubes even though our extraction below uses scikit-image.
shim = types.ModuleType('torchmcubes')
def unused(*args):
    raise RuntimeError('Use the memory-bounded extractor in generate.py')
shim.marching_cubes = unused
sys.modules['torchmcubes'] = shim
sys.path.insert(0, str(paths.VENDOR))
from tsr.system import TSR
from tsr.utils import resize_foreground

def stage(message):
    print('STAGE: '+message, flush=True)

def generate(folder, resolution=256, size_mm=100, remove_bg=True, largest=False):
    folder = Path(folder)
    start = time.perf_counter()
    torch.set_num_threads(6)
    if not torch.cuda.is_available():
        raise RuntimeError('CUDA is unavailable. Run the setup hardware check before generating.')
    torch.cuda.reset_peak_memory_stats()
    stage('Preparing image')
    image = ImageOps.exif_transpose(Image.open(folder / 'original.png')).convert('RGBA')
    image.thumbnail((1536,1536))
    if remove_bg and image.getextrema()[3][0] == 255:
        import rembg
        image = rembg.remove(image, session=rembg.new_session('u2net', providers=['CPUExecutionProvider']))
    if image.getextrema()[3][0] < 255:
        if image.getextrema()[3][1] == 0:
            raise ValueError('Background removal left no visible object.')
        image = resize_foreground(image, 0.85)
    image.save(folder / 'cutout.png')
    rgba = np.asarray(image).astype(np.float32)/255
    rgb = rgba[:,:,:3]*rgba[:,:,3:4]+0.5*(1-rgba[:,:,3:4])
    prepared = Image.fromarray((rgb*255).astype(np.uint8))
    prepared.save(folder / 'prepared.png')
    stage('Loading TripoSR')
    model = TSR.from_pretrained(str(paths.ROOT/'models'/'TripoSR'), config_name='config.yaml', weight_name='model.ckpt').eval().to('cuda')
    model.renderer.set_chunk_size(4096)
    stage('Reconstructing shape on GPU')
    with torch.inference_mode():
        codes = model([prepared], device='cuda').detach()
    # Offload the image transformer after encoding; only the decoder is needed now.
    model.to('cpu')
    model.decoder.to('cuda')
    gc.collect()
    torch.cuda.empty_cache()
    radius = model.renderer.cfg.radius
    density = np.empty(resolution**3, dtype=np.float32)
    stage(f'Sampling geometry ({resolution} cubed)')
    last_percent=-1
    with torch.inference_mode():
        for offset in range(0, density.size, 65536):
            idx = np.arange(offset, min(offset+65536, density.size))
            points = np.stack((idx//(resolution*resolution), (idx//resolution)%resolution, idx%resolution),axis=-1)
            positions = torch.from_numpy((points.astype(np.float32)/(resolution-1)*2-1)*radius).to('cuda')
            result = model.renderer.query_triplane(model.decoder, positions, codes[0])
            density[offset:offset+len(idx)] = result['density_act'].flatten().cpu().numpy()
            del result, positions
            percent=int((offset+len(idx))/density.size*20)*5
            if percent!=last_percent:
                stage(f'Sampling geometry · {percent}%')
                last_percent=percent
    field = density.reshape((resolution,)*3)
    threshold = 25.0
    boundary = any(np.any(face > threshold) for face in (field[0],field[-1],field[:,0],field[:,-1],field[:,:,0],field[:,:,-1]))
    stage('Extracting mesh on CPU')
    vertices, faces, _, _ = marching_cubes(field, level=threshold, gradient_direction='descent')
    vertices = (vertices/(resolution-1)*2-1)*radius
    colors = []
    with torch.inference_mode():
        for offset in range(0,len(vertices),4096):
            result = model.renderer.query_triplane(model.decoder, torch.from_numpy(vertices[offset:offset+4096].copy()).to('cuda'), codes[0])
            colors.append(result['color'].cpu().numpy())
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, vertex_colors=np.concatenate(colors), process=True)
    source_components = len(mesh.split(only_watertight=False))
    if largest:
        mesh = max(mesh.split(only_watertight=False), key=lambda m: m.area)
    mesh.fix_normals()
    trimesh.repair.fill_holes(mesh)
    mesh.apply_scale(size_mm / float(mesh.extents.max()))
    mesh.apply_translation([-mesh.centroid[0], -mesh.centroid[1], -mesh.bounds[0,2]])
    stage('Exporting STL, OBJ and GLB')
    mesh.export(folder / 'model.stl')
    mesh.export(folder / 'model.obj')
    # GLB uses metres; STL and OBJ use millimetres for slicers.
    preview = mesh.copy()
    preview.apply_scale(0.001)
    preview.export(folder / 'model.glb', include_normals=True)
    components = mesh.split(only_watertight=False)
    report = dict(engine='TripoSR', resolution=resolution, size_mm=size_mm,
        elapsed_seconds=round(time.perf_counter()-start,2), gpu=torch.cuda.get_device_name(),
        peak_vram_mb=round(torch.cuda.max_memory_allocated()/1024**2),
        vertices=len(mesh.vertices), faces=len(mesh.faces), watertight=bool(mesh.is_watertight),
        winding_consistent=bool(mesh.is_winding_consistent), positive_volume=bool(mesh.is_volume),
        components=len(components), source_components=source_components,
        dimensions_mm=mesh.extents.round(3).tolist(), boundary_clipped=bool(boundary),
        notes=['Wall thickness, unsupported details, likeness and overhangs need inspection in your slicer.',
               'Unseen surfaces are inferred from one image. A closed mesh is not a guarantee of printability.'])
    (folder / 'report.json').write_text(json.dumps(report, indent=2))
    stage('Completed')
    return report

if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('folder')
    p.add_argument('--resolution',type=int,choices=[128,256,384],default=256)
    p.add_argument('--size',type=float,default=100)
    p.add_argument('--keep-background',action='store_true')
    p.add_argument('--largest',action='store_true')
    a = p.parse_args()
    generate(a.folder,a.resolution,a.size,not a.keep_background,a.largest)
