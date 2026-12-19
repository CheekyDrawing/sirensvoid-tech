import {test} from 'node:test';import assert from 'node:assert/strict';
import {probeWorkerFilesystem,mayRecoverWorker} from './worker-filesystem-health.mjs';
const good=()=>new Response('window.SirensFirstPost = {};',{headers:{'content-type':'application/javascript'}});
test('Worker probe validates real JS, not an HTML login/fallback',async()=>{
 assert.equal((await probeWorkerFilesystem(3002,{request:async()=>good()})).ok,true);
 assert.equal((await probeWorkerFilesystem(3002,{request:async()=>new Response('<html>login</html>',{headers:{'content-type':'text/html'}})})).ok,false);
 assert.equal((await probeWorkerFilesystem(3002,{request:async()=>new Response('unrelated',{headers:{'content-type':'application/javascript'}})})).ok,false);
});
test('Probe targets only three known local workers and never sends cookies',async()=>{
 let calls=0;assert.equal((await probeWorkerFilesystem(80,{request:async()=>{calls++;return good();}})).ok,false);assert.equal(calls,0);
 await probeWorkerFilesystem(3003,{request:async(url,options)=>{assert.equal(url,'http://127.0.0.1:3003/sv-first-post.js');assert(!Object.keys(options.headers).some(k=>/cookie|authorization/i.test(k)));return good();}});
});
test('Probe handles timeout, error, redirect and excessive response safely',async()=>{
 const request=async(url,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));
 assert.equal((await probeWorkerFilesystem(3004,{request,timeoutMs:5})).error,'filesystem_probe_timeout');
 assert.equal((await probeWorkerFilesystem(3004,{request:async()=>{throw Error('offline');}})).ok,false);
 assert.equal((await probeWorkerFilesystem(3004,{request:async()=>new Response('',{status:307})})).ok,false);
 assert.equal((await probeWorkerFilesystem(3004,{request:async()=>new Response('x'.repeat(270000),{headers:{'content-type':'application/javascript'}})})).error,'asset_too_large');
});
const now=Date.parse('2026-10-18T04:00:00Z'),bad={name:'sv-web-3002',ok:false},goodRow={name:'sv-web-3003',ok:true};
const pm2=[{name:bad.name,status:'online',uptime:now-120000},{name:goodRow.name,status:'online',uptime:now-120000}];
test('Recovery requires a failed known mature worker and another working peer',()=>{
 assert(mayRecoverWorker(bad,[bad,goodRow],pm2,{},now));
 assert(!mayRecoverWorker({...bad,name:'unrelated-service'},[bad,goodRow],pm2,{},now));
 assert(!mayRecoverWorker(bad,[bad],pm2,{},now));
 assert(!mayRecoverWorker({...bad,ok:true},[bad,goodRow],pm2,{},now));
 assert(!mayRecoverWorker(bad,[bad,goodRow],pm2.map(p=>({...p,status:'stopped'})),{},now));
 assert(!mayRecoverWorker(bad,[bad,goodRow],pm2.map(p=>({...p,uptime:now-1000})),{},now));
});
test('Recovery cooldown prevents a restart loop for fifteen minutes',()=>{
 assert(!mayRecoverWorker(bad,[bad,goodRow],pm2,{[bad.name]:new Date(now-14*60000).toISOString()},now));
 assert(mayRecoverWorker(bad,[bad,goodRow],pm2,{[bad.name]:new Date(now-15*60000).toISOString()},now));
});
