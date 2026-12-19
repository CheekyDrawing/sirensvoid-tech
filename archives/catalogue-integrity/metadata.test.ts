import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import Database from 'better-sqlite3';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'sv-metadata-fixtures-'));
process.env.SV_VAULT_SEARCH_INDEX=path.join(tmp,'search.sqlite');
const index=require('./lib/vaultSearchIndex');
const fixture={id:'fixture.jpg',filename:'fixture.jpg',title:'Landscape at sunset',mime:'image/jpeg',kind:'image',state:'ACTIVE',reviewState:'APPROVED',categories:['images'],tags:['landscape'],url:'/fixture.jpg',contentHash:'a'.repeat(64),canonicalSourceId:'fixture-source'};
test('search retains identity evidence and excludes held records',()=>{
 index.rebuildVaultSearchIndex([fixture,...['QUARANTINED','CREATOR_REVIEW','REJECTED','HIDDEN','DELETED'].map((reviewState,i)=>({...fixture,id:`held-${i}.jpg`,reviewState}))]);
 const db=new Database(process.env.SV_VAULT_SEARCH_INDEX,{readonly:true});
 const rows=db.prepare('select payload from media').all() as any[];assert.equal(rows.length,1);
 const payload=JSON.parse(rows[0].payload);assert.equal(payload.contentHash,fixture.contentHash);assert.equal(payload.canonicalSourceId,fixture.canonicalSourceId);db.close();
 assert.equal(index.vaultSearchPublicCounts().total,1);
});
function extract(source:string,name:string,endMarker:string){const start=source.indexOf(`function ${name}(`),end=source.indexOf(endMarker,start);assert.ok(start>=0&&end>start);return source.slice(start,end)}
test('publisher title survives storage-path and unrelated caption spam',()=>{
 const source=fs.readFileSync('/opt/archive-integrity-fix-20261011/manual-live-post.mjs','utf8');
 const fn=extract(source,'buildVaultPostMeta','async function safeJson');
 const context={normalizeVaultBatchMeta:(x:any)=>x||{},looksSourceSpam:(s:any)=>/mega|telegram/i.test(String(s)),normalizeLinks:(x:any)=>x||[],normalizeHashTags:(x:any)=>x||[]};
 const run=vm.runInNewContext(fn+';buildVaultPostMeta',context);
 const result=run({batchMeta:{title:'Landscape at sunset',caption:'telegram spam'},organized:{caption:'A mountain landscape'},files:[{path:'/mnt/mega-batch/file.jpg'}]});
 assert.equal(result.title,'Landscape at sunset');assert.equal(result.caption,'A mountain landscape');
});
test('index sync scrubs only the offending visible field',()=>{
 const source=fs.readFileSync('/opt/archive-integrity-fix-20261011/sv-sync-vault-index.sh','utf8');
 const run=vm.runInNewContext(extract(source,'cleanItem','function write(')+';cleanItem',{looksSourceSpam:(s:any)=>/mega|telegram/i.test(String(s)),union:(a:any[],b:any[])=>[...a,...b]});
 const result=run({...fixture,sourcePath:'/mnt/mega-batch/file.jpg',caption:'telegram spam'});
 assert.equal(result.title,fixture.title);assert.equal(result.caption,'New media in Sirens Vault.');assert.equal(result.sourcePath,'/mnt/mega-batch/file.jpg');
});
