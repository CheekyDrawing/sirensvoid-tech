const WEB_NAMES=new Set(['sv-web-3002','sv-web-3003','sv-web-3004']);
export async function probeWorkerFilesystem(port,{request=fetch,timeoutMs=5000}={}){
 if(![3002,3003,3004].includes(Number(port)))return {ok:false,error:'invalid_worker'};
 const started=Date.now(),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
 try{
  const r=await request(`http://127.0.0.1:${port}/sv-first-post.js`,{signal:controller.signal,redirect:'manual',headers:{'user-agent':'SirensVoidWorkerHealth/1.0','cache-control':'no-cache'}});
  if(r.status!==200||!/(?:javascript|ecmascript)/i.test(r.headers.get('content-type')||'')){await r.body?.cancel();return {ok:false,status:r.status,error:'asset_contract'};}
  const reader=r.body?.getReader();if(!reader)return {ok:false,error:'asset_empty'};
  let bytes=0,text='';const decoder=new TextDecoder();while(true){const next=await reader.read();if(next.done)break;bytes+=next.value.byteLength;if(bytes>256*1024){await reader.cancel();return {ok:false,error:'asset_too_large'};}text+=decoder.decode(next.value,{stream:true});}
  text+=decoder.decode();return {ok:text.includes('window.SirensFirstPost'),status:r.status,ms:Date.now()-started,...(!text.includes('window.SirensFirstPost')?{error:'asset_marker_missing'}:{})};
 }catch(e){return {ok:false,error:controller.signal.aborted?'filesystem_probe_timeout':e.name,ms:Date.now()-started};}
 finally{clearTimeout(timer);}
}
export function mayRecoverWorker(row,rows,pm2,previous={},now=Date.now()){
 if(!WEB_NAMES.has(row.name)||row.ok)return false;
 const running=pm2.find(p=>p.name===row.name);if(running?.status!=='online'||now-Number(running.uptime||now)<60000)return false;
 if(!rows.some(r=>r.name!==row.name&&WEB_NAMES.has(r.name)&&r.ok&&pm2.some(p=>p.name===r.name&&p.status==='online')))return false;
 const last=Date.parse(previous[row.name]||'');return !Number.isFinite(last)||now-last>=15*60*1000;
}
