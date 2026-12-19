import paths
import json
import shutil
import trimesh

if __name__=='__main__':
    source=paths.OUTPUTS/__import__('os').environ['LOCAL3D_REFERENCE_JOB']
    target=paths.ROOT/'experiments'/'bust-recovery'
    target.mkdir(parents=True,exist_ok=True)
    mesh=trimesh.load(source/'model.stl',force='mesh')
    pieces=sorted(mesh.split(only_watertight=False),key=lambda p:p.area,reverse=True)
    pieces[0].export(target/'original-main.stl')
    shutil.copy2(source/'original.png',target/'reference.png')
    shutil.copy2(source/'prepared.png',target/'prepared.png')
    report=dict(source_job=source.name,original_faces=len(mesh.faces),original_components=len(pieces),main_faces=len(pieces[0].faces),main_watertight=bool(pieces[0].is_watertight),main_dimensions_mm=pieces[0].extents.tolist())
    (target/'baseline.json').write_text(json.dumps(report,indent=2))
    print(json.dumps(report),flush=True)
