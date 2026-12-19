import paths
import json
import hashlib
import queue
import subprocess
import sys
import threading
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps, UnidentifiedImageError
from progress import stage_progress

HERE = Path(__file__).resolve().parent
work = queue.Queue()
lock = threading.Lock()
jobs = {}

def save(job):
    with lock:
        jobs[job['id']] = job.copy()
        target = paths.OUTPUTS / job['id'] / 'job.json'
        tmp = target.with_suffix('.tmp')
        tmp.write_text(json.dumps(job,indent=2),encoding='utf-8')
        tmp.replace(target)

def run_generation(job,command,heartbeat_interval=2):
    folder=paths.OUTPUTS/job['id']
    started=time.monotonic()
    now=datetime.now(timezone.utc).isoformat()
    job.update(status='running',stage='Starting local worker',started=now,heartbeat_at=now,last_activity_at=now,elapsed_seconds=0,progress_percent=0)
    save(job)
    try:
        with (folder/'generation.log').open('w',encoding='utf-8') as log:
            process=subprocess.Popen(command,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,encoding='utf-8',errors='replace',cwd=HERE,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            lines=queue.Queue()
            def read_output():
                try:
                    for line in process.stdout:lines.put(line)
                finally:lines.put(None)
            threading.Thread(target=read_output,daemon=True).start()
            last_heartbeat=0
            while True:
                try:line=lines.get(timeout=heartbeat_interval)
                except queue.Empty:line=''
                if line is None:break
                if line:
                    log.write(line);log.flush()
                    if line.startswith('STAGE:'):
                        job['stage']=line.removeprefix('STAGE:').strip()
                        job['progress_percent']=stage_progress(job['stage'],job['progress_percent'])
                        job['last_activity_at']=datetime.now(timezone.utc).isoformat()
                if time.monotonic()-last_heartbeat>=heartbeat_interval or line.startswith('STAGE:'):
                    job.update(heartbeat_at=datetime.now(timezone.utc).isoformat(),elapsed_seconds=round(time.monotonic()-started,1))
                    save(job)
                    last_heartbeat=time.monotonic()
            code=process.wait()
            process.stdout.close()
        if code:
            tail=(folder/'generation.log').read_text(encoding='utf-8')[-1500:]
            raise RuntimeError(tail)
        report=json.loads((folder/'report.json').read_text())
        if not all((folder/name).is_file() for name in ('model.stl','model.obj','model.glb')):
            raise RuntimeError('Generation ended without all model exports.')
        job.update(status='completed',stage='Ready to inspect',progress_percent=100,report=report)
    except Exception as e:
        job.update(status='failed',stage='Generation failed',error=str(e))
    job.update(heartbeat_at=datetime.now(timezone.utc).isoformat(),elapsed_seconds=round(time.monotonic()-started,1))
    save(job)

def worker():
    while True:
        job=work.get()
        folder=paths.OUTPUTS/job['id']
        if job.get('engine')=='triposg':
            command=[sys.executable,'-u',str(HERE/'generate_sg.py'),str(folder/'original.png'),str(folder),'--steps','30','--size',str(job['size_mm'])]
        else:
            command=[sys.executable,'-u',str(HERE/'generate.py'),str(folder),'--resolution',str(job['resolution']),'--size',str(job['size_mm'])]
        if not job['remove_bg']:command.append('--keep-background')
        if job['largest']:command.append('--largest')
        try:run_generation(job,command)
        finally:work.task_done()

@asynccontextmanager
async def lifespan(app):
    for filename in paths.OUTPUTS.glob('*/job.json'):
        try:
            job=json.loads(filename.read_text(encoding='utf-8'))
            if job['status'] in ('queued','running'):
                job.update(status='failed',stage='Interrupted by app restart',error='Please submit the image again.')
                save(job)
            else: jobs[job['id']]=job
        except (ValueError,KeyError): pass
    threading.Thread(target=worker,daemon=True).start()
    yield

app=FastAPI(lifespan=lifespan)
app.mount('/static/vendor',StaticFiles(directory=paths.ROOT/'viewer'),name='viewer-vendor')
app.mount('/static',StaticFiles(directory=HERE/'static'),name='static')

@app.middleware('http')
async def local_only(request,call_next):
    # Prevent arbitrary websites from submitting local inference jobs.
    from urllib.parse import urlsplit
    from starlette.responses import JSONResponse
    host=request.headers.get('host','').split(':')[0]
    origin=request.headers.get('origin')
    if host not in ('127.0.0.1','localhost','testserver') or (origin and urlsplit(origin).netloc != request.headers.get('host')):
        return JSONResponse({'detail':'Local access only'},status_code=403)
    return await call_next(request)

@app.get('/')
def home(): return FileResponse(HERE/'static'/'index.html')

@app.get('/api/health')
def health():
    import shutil
    return dict(status='ok',app='local-form',engine='TripoSR',detailed_engine_ready=(paths.ROOT/'sg-ready.json').is_file(),storage=str(paths.ROOT),free_gb=round(shutil.disk_usage(paths.ROOT).free/1024**3,1))

@app.get('/api/jobs')
def listing():
    with lock: return sorted(jobs.values(),key=lambda j:j['created'],reverse=True)

@app.post('/api/jobs/{ident}/single-piece',status_code=201)
def single_piece(ident:str):
    with lock:source=jobs.get(ident)
    if source is None or source['status']!='completed':raise HTTPException(404,'Choose a completed model first.')
    from finish_mesh import single_piece_copy
    job=single_piece_copy(source)
    save(job)
    return job

@app.post('/api/jobs',status_code=202)
async def submit(image:UploadFile=File(...),resolution:int=Form(256),size_mm:float=Form(100),remove_bg:bool=Form(True),largest:bool=Form(False),engine:str=Form('triposr')):
    import io
    import math
    if resolution not in (128,256,384) or not math.isfinite(size_mm) or not 10<=size_mm<=1000:
        raise HTTPException(400,'Choose a supported quality and size between 10 and 1000 mm.')
    if engine not in ('triposr','triposg'):raise HTTPException(400,'Unknown generation engine.')
    if engine=='triposg' and (not (paths.ROOT/'sg-ready.json').is_file() or resolution!=256):
        raise HTTPException(400,'The detailed engine must pass its setup test and uses Standard geometry.')
    data=await image.read(20*1024*1024+1)
    if len(data)>20*1024*1024: raise HTTPException(413,'Maximum upload is 20 MB.')
    image_digest=hashlib.sha256(data).hexdigest()
    with lock:
        duplicate=next((j.copy() for j in jobs.values() if j['status'] in ('queued','running') and j.get('image_digest')==image_digest and (j.get('engine','triposr'),j['resolution'],j['size_mm'],j['remove_bg'],j['largest'])==(engine,resolution,size_mm,remove_bg,largest)),None)
    if duplicate:return duplicate
    if work.qsize()>=8: raise HTTPException(429,'Queue is full. Wait for a generation to finish.')
    try:
        img=Image.open(io.BytesIO(data))
        if img.width*img.height>25_000_000: raise ValueError('Maximum image size is 25 megapixels.')
        img=ImageOps.exif_transpose(img).convert('RGBA')
    except (UnidentifiedImageError,OSError,ValueError,Image.DecompressionBombError) as e:
        raise HTTPException(400,'Please choose a valid PNG, JPEG or WebP under 25 megapixels.') from e
    ident=uuid.uuid4().hex
    folder=paths.OUTPUTS/ident
    folder.mkdir()
    img.save(folder/'original.png')
    job=dict(id=ident,name=Path(image.filename or 'Image').name[:100],created=datetime.now(timezone.utc).isoformat(),status='queued',stage='Waiting for GPU',resolution=resolution,size_mm=size_mm,remove_bg=remove_bg,largest=largest,engine=engine,image_digest=image_digest)
    save(job)
    work.put(job)
    return job

@app.get('/api/jobs/{ident}/{filename}')
def artifact(ident:str,filename:str):
    if len(ident)!=32 or any(c not in '0123456789abcdef' for c in ident): raise HTTPException(404)
    allowed={'original.png','cutout.png','prepared.png','model.stl','model.obj','model.glb','report.json','generation.log'}
    if filename not in allowed: raise HTTPException(404)
    path=paths.OUTPUTS/ident/filename
    if not path.is_file(): raise HTTPException(404)
    return FileResponse(path,filename=filename if filename.endswith(('.stl','.obj','.json','.log')) else None)

if __name__=='__main__':
    import uvicorn
    uvicorn.run(app,host='127.0.0.1',port=7865,access_log=False)
