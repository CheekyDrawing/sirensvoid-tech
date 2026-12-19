const fs=require('fs'),vm=require('vm'),assert=require('assert/strict'),ts=require('typescript');
let state=null,marker=false,irreversible=false,created=0,locked=0;const out={};const profile={id:'fixture-profile',handle:'fixture',role:'USER'};
const session={userId:'fixture-user',expiresAt:new Date(Date.now()+60000),user:{profile}};
const db={$transaction:async fn=>fn(db),$executeRawUnsafe:async()=>{locked++;},session:{create:async()=>{created++;},findFirst:async()=>session},profile:{findUnique:async()=>profile}};
const mocks={'@/lib/prisma':{prisma:db},'@/lib/accountDeletionLifecycle':{readDeletionState:async()=>state},'@/lib/accountDeletionVisibility':{lifecycleSessionBlocked:()=>marker},'next/headers':{cookies:async()=>({get:()=>null})},'node:fs':{existsSync:()=>irreversible}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(__dirname+'/session.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,{exports:out,require:n=>mocks[n]||require(n),process:{cwd:()=>'/fixture'},console,Buffer});
(async()=>{
 await out.createSession('fixture-user');assert.equal(created,1);assert.equal(locked,1);
 for(const status of ['PENDING','RESTORING','PURGING','BLOCKED']){state={status};await assert.rejects(()=>out.createSession('fixture-user'),/ACCOUNT_DELETION_IN_PROGRESS/);}assert.equal(created,1);
 state={status:'REACTIVATED'};marker=true;assert.equal(await out.validateSessionToken('old-token'),null);await assert.rejects(()=>out.createSession('fixture-user'));
 marker=false;await out.createSession('fixture-user');assert.equal(created,2);assert.equal((await out.validateSessionToken('normal-token')).handle,'fixture');
 irreversible=true;await assert.rejects(()=>out.createSession('fixture-user'));assert.equal(await out.validateSessionToken('old-token'),null);
 console.log('PASS: session creation serialized with deletion, pending/expired/blocked accounts cannot mint tokens, old-device tokens denied, recovered accounts work, permanent-erasure guard preserved. Mock sessions only.');
})().catch(e=>{console.error(e);process.exitCode=1});
