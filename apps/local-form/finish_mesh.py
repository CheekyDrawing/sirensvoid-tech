import json
import shutil
import time
import uuid
from datetime import datetime, timezone

import trimesh
import paths

def single_piece_copy(source):
    started=time.perf_counter()
    original=paths.OUTPUTS/source['id']
    # GLB preserves vertex colours when present. Its coordinates are metres.
    mesh=trimesh.load(original/'model.glb',force='mesh')
    mesh.apply_scale(1000)
    mesh.process(validate=True)
    parts=mesh.split(only_watertight=False)
    if not parts:raise ValueError('No mesh pieces were found.')
    mesh=max(parts,key=lambda p:p.area)
    mesh.fix_normals()
    trimesh.repair.fill_holes(mesh)
    mesh.apply_translation([-mesh.centroid[0],-mesh.centroid[1],-mesh.bounds[0,2]])
    ident=uuid.uuid4().hex
    folder=paths.OUTPUTS/ident
    folder.mkdir()
    for file in ('original.png','prepared.png','cutout.png'):
        if (original/file).is_file():shutil.copy2(original/file,folder/file)
    mesh.export(folder/'model.stl')
    mesh.export(folder/'model.obj')
    glb=mesh.copy();glb.apply_scale(.001);glb.export(folder/'model.glb',include_normals=True)
    report=dict(source['report'])
    report.update(vertices=len(mesh.vertices),faces=len(mesh.faces),watertight=bool(mesh.is_watertight),positive_volume=bool(mesh.is_volume),winding_consistent=bool(mesh.is_winding_consistent),components=len(mesh.split(only_watertight=False)),source_components=len(parts),dimensions_mm=mesh.extents.round(3).tolist(),derived_from=source['id'],postprocess_seconds=round(time.perf_counter()-started,2),notes=['Saved the largest piece by surface area; all other pieces were omitted from this copy.','Source scale is preserved. Wall thickness, overhangs, supports and likeness still need inspection.'])
    (folder/'report.json').write_text(json.dumps(report,indent=2))
    (folder/'generation.log').write_text(f"Main-piece copy of {source['id']}. No AI regeneration.\n")
    job=dict(source)
    job.update(id=ident,name=source['name']+' · main piece',created=datetime.now(timezone.utc).isoformat(),status='completed',stage='Main piece saved',largest=True,report=report)
    return job
