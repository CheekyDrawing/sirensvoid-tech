"""Bounded-frame GPU enhancement. Original media is never overwritten."""
import argparse
from fractions import Fraction
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import urllib.request
from native_process import execute

def run(args,timeout=120):
    result=subprocess.run(args,capture_output=True,text=True,timeout=timeout)
    if result.returncode:raise RuntimeError(Path(args[0]).name+': '+result.stderr[-500:])
    return result.stdout
def probe(source):
    data=json.loads(run(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(source)]))
    return next(row for row in data['streams'] if row.get('codec_type')=='video'),float(data['format']['duration'])
def enhance(source,output,profile,root,batch_size=48,upscale=None,force_cpu=False):
    status_token=os.environ.pop('ASTRA_VIP_ENHANCE_STATUS_TOKEN','')
    last_report=0
    def progress_report(payload,force=False):
        nonlocal last_report
        temp=root/'enhance-progress.json.tmp';temp.write_text(json.dumps(payload));os.replace(temp,root/'enhance-progress.json')
        if status_token and (force or time.time()-last_report>=60):
            last_report=time.time()
            try:
                req=urllib.request.Request(os.environ.get('ASTRA_ENHANCE_STATUS_URL', 'http://127.0.0.1:8899/api/scout/vip-lounge/enhancement-status'),
                    data=json.dumps(payload).encode(),headers={'Authorization':'Bearer '+status_token,'Content-Type':'application/json'})
                with urllib.request.urlopen(req,timeout=8) as response:response.read()
            except Exception:pass
    source,output,root=Path(source).resolve(),Path(output).resolve(),Path(root).resolve()
    if source==output:raise ValueError('Original source must not be overwritten')
    stream,duration=probe(source);fps=Fraction(stream.get('avg_frame_rate') or stream.get('r_frame_rate') or '30/1')
    if not 0<float(fps)<=120:raise ValueError('Unsupported frame rate')
    nominal=Fraction(stream.get('r_frame_rate') or str(fps))
    if abs(float(nominal/fps)-1)>.01:raise ValueError('Variable-frame-rate source requires normalization')
    total=int(stream.get('nb_frames') or 0)
    if not total:
        counted=json.loads(run(['ffprobe','-v','error','-count_frames','-select_streams','v:0','-show_entries','stream=nb_read_frames','-of','json',str(source)]))
        total=int(counted['streams'][0]['nb_read_frames'])
    if not total:raise ValueError('No decodable frames')
    width,height=int(stream['width']),int(stream['height'])
    if stream.get('color_transfer') in ('smpte2084','arib-std-b67'):raise ValueError('HDR source requires a colour conversion profile')
    if any(row.get('side_data_type')=='Spherical Mapping' for row in stream.get('side_data_list',[])):raise ValueError('Native VR must use its own admission lane')
    if width>=2560 and height>=1440:
        output.parent.mkdir(parents=True,exist_ok=True)
        codec=['-c:v','copy'] if stream.get('codec_name')=='h264' and stream.get('pix_fmt')=='yuv420p' else ['-c:v','libx264','-preset','fast','-crf','18','-threads','2','-pix_fmt','yuv420p']
        run(['ffmpeg','-nostdin','-v','error','-y','-i',str(source),'-map','0:v:0','-map','0:a:0?',*codec,'-c:a','aac','-b:a','192k','-movflags','+faststart',str(output)],1800)
        return {'ok':True,'output':str(output),'aiEnhanced':False,'enhancementModel':'native-resolution-remux','scale':1,'sourceWidth':width,'sourceHeight':height,'sourceFrames':total}
    scale=2 if width>=1280 and height>=720 else 4
    model='realesr-animevideov3' if profile=='anime' else 'realesrgan-x4plus'
    model_scale=scale if profile=='anime' else 4
    bytes_per_frame=width*height*3*(1+model_scale*model_scale)
    batch_size=max(1,min(batch_size,int((512*1024*1024)/max(1,bytes_per_frame))))
    work=root/'enhance-work';work.mkdir(parents=True,exist_ok=True)
    if shutil.disk_usage(work).free<4*1024**3:raise RuntimeError('Insufficient enhancement disk headroom')
    job=Path(tempfile.mkdtemp(prefix='chunked-',dir=work)).resolve()
    assert job.parent==work.resolve() and job.name.startswith('chunked-')
    frames=job/'frames';enhanced=job/'enhanced';segments=[];encoder='libx264' if force_cpu else None
    started=time.time()
    try:
        progress_report({'state':'enhancing','framesProcessed':0,'framesTotal':total,'batchFrames':batch_size,'timingVersion':2},True)
        for index,start in enumerate(range(0,total,batch_size)):
            if time.time()-started>2*3600:raise RuntimeError('Enhancement job exceeded two-hour budget')
            count=min(batch_size,total-start);frames.mkdir();enhanced.mkdir()
            seek=max(0,float(Fraction(start,1)/fps)-.000001)
            run(['ffmpeg','-nostdin','-v','error','-ss',f'{seek:.9f}','-i',str(source),'-frames:v',str(count),'-vsync','0',str(frames/'frame%08d.png')])
            if len(list(frames.glob('*.png')))!=count:raise RuntimeError('Source frame count mismatch')
            if upscale:upscale(frames,enhanced,model_scale)
            else:
                tool=root/'tools/realesrgan-ncnn-vulkan/realesrgan-ncnn-vulkan.exe'
                result=execute([str(tool),'-i',str(frames),'-o',str(enhanced),'-m',str(tool.parent/'models'),'-n',model,'-s',str(model_scale),'-f','png','-g','0','-t','128'],root/'native-process-logs'/f'{job.name}-{index}',1800)
                if not result['ok']:raise RuntimeError('GPU enhancement failed; see '+result['stderrLog'])
            if len(list(enhanced.glob('*.png')))!=count:raise RuntimeError('Enhanced frame count mismatch')
            segment=job/f'chunk-{index:05d}.mp4'
            prefix=['ffmpeg','-nostdin','-y','-v','error','-framerate',str(fps),'-i',str(enhanced/'frame%08d.png'),'-an']
            if model_scale!=scale:prefix+=['-vf',f'scale={width*scale}:{height*scale}:flags=lanczos']
            if encoder!='libx264':
                try:run(prefix+['-c:v','h264_nvenc','-preset','p5','-cq','18','-pix_fmt','yuv420p',str(segment)]);encoder='h264_nvenc'
                except RuntimeError:
                    if index>0:raise
                    encoder='libx264'
            if encoder=='libx264':run(prefix+['-c:v','libx264','-preset','fast','-crf','18','-threads','2','-pix_fmt','yuv420p',str(segment)])
            segments.append(segment)
            for directory in (frames,enhanced):
                assert directory.resolve().parent==job and directory.name in ('frames','enhanced')
                shutil.rmtree(directory)
            progress={'state':'enhancing','framesProcessed':start+count,'framesTotal':total,'batchFrames':batch_size,'elapsedSeconds':round(time.time()-started,1),'timingVersion':2}
            progress_report(progress)
        listing=job/'chunks.txt'
        listing.write_text(''.join("file '"+part.name+"'\nduration "+f'{float(Fraction(min(batch_size,total-index*batch_size),1)/fps):.12f}'+"\n" for index,part in enumerate(segments)))
        output.parent.mkdir(parents=True,exist_ok=True)
        run(['ffmpeg','-nostdin','-v','error','-y','-f','concat','-safe','1','-i',str(listing),'-i',str(source),
            '-map','0:v:0','-map','1:a:0?','-c:v','copy','-c:a','aac','-b:a','192k',
            '-af','apad','-t',f'{float(Fraction(total,1)/fps):.12f}','-movflags','+faststart',str(output)],180)
        measured,out_duration=probe(output)
        if int(measured['width'])!=width*scale or int(measured['height'])!=height*scale or abs(out_duration-duration)>.25 or int(measured.get('nb_frames') or 0)!=total:
            raise RuntimeError('Enhanced output geometry or duration changed')
        progress_report({'state':'enhanced','framesProcessed':total,'framesTotal':total,'timingVersion':2},True)
        return {'ok':True,'output':str(output),'aiEnhanced':True,'enhancementModel':model,'scale':scale,
            'sourceWidth':width,'sourceHeight':height,'batchFrames':batch_size,'sourceFrames':total,'encoder':encoder}
    finally:
        resolved=job.resolve()
        if resolved.parent!=work.resolve() or not resolved.name.startswith('chunked-'):raise RuntimeError('Refusing cleanup outside enhancement workspace')
        shutil.rmtree(resolved)

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('source');parser.add_argument('output');parser.add_argument('--profile',choices=['general','anime'],default='general');parser.add_argument('--root',required=True);args=parser.parse_args()
    try:report=enhance(args.source,args.output,args.profile,args.root)
    except Exception as error:report={'ok':False,'error':type(error).__name__+': '+str(error)[:500]}
    print(json.dumps(report,separators=(',',':')))
    raise SystemExit(0 if report['ok'] else 1)
