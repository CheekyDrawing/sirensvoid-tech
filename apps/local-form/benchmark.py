"""Exercise real uploads, the serial queue, GPU inference and exported STL files."""
import paths
import json
import time
import requests
import trimesh

BASE='http://127.0.0.1:7865'

if __name__=='__main__':
    ids=[]
    for name,resolution in [('poly_fox.png',128),('poly_fox.png',256),('horse.png',256)]:
        with (paths.VENDOR/'examples'/name).open('rb') as image:
            response=requests.post(BASE+'/api/jobs',files={'image':(f'Benchmark {resolution} - {name}',image,'image/png')},data={'resolution':resolution,'size_mm':100,'remove_bg':'true','largest':'false'},timeout=30)
        response.raise_for_status()
        job=response.json()
        ids.append(job['id'])
        print(f"Queued {name} at {resolution}: {job['id']}",flush=True)
    deadline=time.monotonic()+1800
    previous=None
    while time.monotonic()<deadline:
        response=requests.get(BASE+'/api/jobs',timeout=20)
        response.raise_for_status()
        jobs=[j for j in response.json() if j['id'] in ids]
        state=[(j['id'],j['status'],j['stage']) for j in jobs]
        if state!=previous:
            for j in jobs: print(j['name'],j['status'],j['stage'],flush=True)
            previous=state
        if len(jobs)==len(ids) and all(j['status'] in ('completed','failed') for j in jobs): break
        time.sleep(3)
    else: raise RuntimeError('Benchmark timeout; check the app queue.')
    summary=[]
    for job in sorted(jobs,key=lambda j:j['created']):
        if job['status']!='completed':
            print(job.get('error'),flush=True)
            summary.append(dict(name=job['name'],status='failed',error=job.get('error')))
            continue
        folder=paths.OUTPUTS/job['id']
        mesh=trimesh.load(folder/'model.stl',force='mesh')
        report=job['report']
        assert abs(mesh.extents.max()-100)<0.01,'STL units/scale mismatch'
        assert len(mesh.faces)==report['faces'],'STL face count mismatch'
        assert mesh.is_watertight==report['watertight'],'STL closure mismatch'
        for file in ('model.stl','model.obj','model.glb','report.json'):
            r=requests.get(BASE+f"/api/jobs/{job['id']}/{file}",timeout=30)
            assert r.status_code==200 and len(r.content)>0,f'Export unavailable: {file}'
        summary.append(dict(name=job['name'],id=job['id'],status='completed',**report))
    destination=paths.ROOT/'benchmark-results.json'
    destination.write_text(json.dumps(summary,indent=2))
    print(json.dumps(summary,indent=2),flush=True)
    if any(j['status']!='completed' for j in summary): raise SystemExit(1)
