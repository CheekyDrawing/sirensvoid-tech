const fs=require('fs'),os=require('os'),path=require('path'),vm=require('vm'),assert=require('assert/strict'),ts=require('typescript');
const base=fs.mkdtempSync(path.join(os.tmpdir(),'sv-auto-delete-worker-'));fs.chmodSync(base,0o700);
async function scenario(mode){
 let gone=false,executed=0,tickets=0,complete=false,blocked=false;const out={};
 const row={userId:'fixture-user',profileId:'fixture-profile',status:'PURGING',requestedAt:new Date('2026-10-01T00:00:00Z'),deleteAfter:new Date('2026-10-31T00:00:00Z'),ticketId:null};
 const db={$queryRawUnsafe:async()=>[],$executeRawUnsafe:async q=>{if(q.includes("status='COMPLETE'"))complete=true;if(q.includes("status='BLOCKED'"))blocked=true;return 1;},$disconnect:async()=>{},user:{count:async()=>gone?0:1},profile:{count:async()=>gone?0:1,findUnique:async()=>({id:'fixture-profile',role:'USER',handle:'fixture',user:{email:'fixture@example.invalid'}})}};
 const mocks={
 './lib/prisma':{prisma:db},
 './lib/accountDeletionLifecycle':{reconcileLifecycleVisibility:async()=>{},claimDueDeletion:async()=>mode==='not-due'?null:row},
 './lib/supportStore':{createSupportTicketFromFormData:async form=>{tickets++;assert(form.get('notes').includes('2026-10-31'));return {id:'SUP-20990101-ABCDEF'};},updateSupportTicketDecision:async()=>{}},
 './lib/supportWorkflow':{readSupportWorkflow:async()=>({version:1,replies:[],events:[]}),supportWorkflowPath:id=>path.join(base,id+'.json')},
 './lib/fileTransaction':{withFileTransaction:async(_file,fn)=>fn()},
 'node:child_process':{execFile:(exe,args,opts,callback)=>{executed++;assert(args.includes('--execute'));if(mode==='failure'){callback(Error('fixture timeout'));return;}gone=true;callback(null,{stdout:JSON.stringify({liveAccountRemoved:true})+'\n'});}}
 };
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(__dirname+'/sv-account-lifecycle-worker.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,{exports:out,require:n=>mocks[n]||require(n),process:{env:{SV_RESTORE_ARCHIVED_RUNTIME:"1"},execPath:process.execPath,cwd:()=>base,exitCode:0},FormData,console,Buffer});
 await out.lifecycleWorkerRun;return {executed,tickets,complete,blocked};
}
(async()=>{
 assert.deepEqual(await scenario('not-due'),{executed:0,tickets:0,complete:false,blocked:false});
 assert.deepEqual(await scenario('due'),{executed:1,tickets:1,complete:true,blocked:false});
 assert.deepEqual(await scenario('failure'),{executed:1,tickets:1,complete:false,blocked:true});
 console.log('PASS: no ticket or deletion before due claim, due deletion runs without admin action, account removal verified before email release, uncertain jobs block reuse. All mail/processor/DB effects mocked.');
})().finally(()=>{assert(path.resolve(base).startsWith(path.join(os.tmpdir(),'sv-auto-delete-worker-')));fs.rmSync(base,{recursive:true,force:true})}).catch(e=>{console.error(e);process.exitCode=1});
