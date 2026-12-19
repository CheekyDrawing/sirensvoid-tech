import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {IntakeIdentityLedger,trackPool,mergePool,hotPoolItems,pictureBatchPlan,pictureIdentity,boundedPictureBody,GROWTH_TARGET} from './intake-capacity.mjs';

test('target is a measurement goal, never a deletion or approval policy',()=>{
 assert.equal(GROWTH_TARGET.totalPerDay,3000);assert.equal(GROWTH_TARGET.perHour,125);assert.equal(GROWTH_TARGET.automaticDeletion,false);
});

test('upload checkpoints preserve remaining batch references and completion',()=>{
 const pool=trackPool({items:[{key:'a',status:'candidate'},{key:'b',status:'candidate'}]});
 let disk=structuredClone(pool);const [a,b]=pool.items;
 const checkpoint=()=>{const merged=mergePool(disk,pool);disk=structuredClone(merged);Object.assign(pool,merged);trackPool(pool);};
 a.mediaUploadCheckpoint={id:'a-upload'};checkpoint();a.status='vaulted';checkpoint();
 b.mediaUploadCheckpoint={id:'b-upload'};checkpoint();b.status='vaulted';checkpoint();
 assert.equal(disk.items.find(i=>i.key==='a').status,'vaulted');
 assert.equal(disk.items.find(i=>i.key==='b').status,'vaulted');
 assert.equal(disk.items.find(i=>i.key==='b').mediaUploadCheckpoint.id,'b-upload');
});

// Server-integration coverage remains in the original October snapshot.
test('PC batch bounded at four and fallback remains one',()=>{
 assert.equal(pictureBatchPlan({requested:100,pcAvailable:true,helperHealthy:true,siteHealthy:true}).count,4);
 assert.equal(pictureBatchPlan({requested:100,helperHealthy:true,siteHealthy:true}).count,1);
 assert.equal(pictureBatchPlan({pcAvailable:true,helperHealthy:false,siteHealthy:true}).count,0);
 assert.equal(pictureBatchPlan({pcAvailable:true,helperHealthy:true,siteHealthy:false}).count,0);
});
test('stale unchanged rows cannot erase another importer insert or publication',()=>{
 const pool=trackPool({items:[{key:'a',status:'candidate'}],uploadCursor:1});
 const current={items:[{key:'a',status:'vaulted'},{key:'b',status:'candidate'}],uploadCursor:4};
 pool.uploadCursor=2;
 const merged=mergePool(current,pool);
 assert.equal(merged.items.length,2);assert.equal(merged.items.find(x=>x.key==='a').status,'vaulted');assert.equal(merged.uploadCursor,4);
});
test('independent item changes merge without losing progress',()=>{
 const pool=trackPool({items:[{key:'a',status:'candidate'},{key:'b',status:'candidate'}]});
 pool.items[0].status='vaulted';
 const merged=mergePool({items:[{key:'a',status:'candidate'},{key:'b',status:'review_required'},{key:'c',status:'candidate'}]},pool);
 assert.deepEqual(new Map(merged.items.map(x=>[x.key,x.status])),new Map([['a','vaulted'],['b','review_required'],['c','candidate']]));
});
test('conflicting writes fail rather than silently replacing a newer decision',()=>{
 const pool=trackPool({items:[{key:'a',status:'candidate'}]});pool.items[0].status='failed';
 assert.throws(()=>mergePool({items:[{key:'a',status:'vaulted'}]},pool),/STALE/);
 assert.throws(()=>mergePool({items:[]},{items:[]}),/SNAPSHOT_REQUIRED/);
});
test('hot queue retains every unfinished job beyond the display-history cap',()=>{
 const active=Array.from({length:2200},(_,i)=>({key:'p'+i,status:i%2?'failed':'candidate'}));
 const terminal=Array.from({length:2200},(_,i)=>({key:'t'+i,status:'review_required'}));
 const hot=hotPoolItems([...terminal,...active]);assert.equal(hot.length,4200);assert.equal(hot.filter(x=>x.key.startsWith('p')).length,2200);
});
test('ledger persists history, duplicate hashes and holds across restart',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'astra-ledger-test-'));let ledger;
 try{
  const file=path.join(dir,'ledger.sqlite');ledger=new IntakeIdentityLedger(file);
  const sha=pictureIdentity(Buffer.from('fixture'));
  const published={key:'a',sourceImageUrl:'https://example.invalid/a.png',contentHash:sha,status:'vaulted',vaultItemId:'vault-a',vaultUrl:'https://example.invalid/vault-a',vaultedAt:'2026-10-11T00:00:00Z'};
  ledger.remember([published,{key:'held',sourceImageUrl:'https://example.invalid/held',status:'review_required'},{key:'pending',sourceImageUrl:'https://example.invalid/pending',status:'candidate'}]);
  ledger.remember([published]);assert.equal(ledger.summary().retainedSnapshots,3);ledger.close();
  ledger=new IntakeIdentityLedger(file);
  assert.equal(ledger.hasSource('other',published.sourceImageUrl),true);assert.equal(ledger.hasSource('held',''),true);assert.equal(ledger.hasSource('pending',''),false);
  assert.equal(ledger.published(sha).id,'vault-a');assert.equal(ledger.published('not-a-hash'),null);
  ledger.remember([{...published,status:'review_required'}]);assert.equal(ledger.published(sha),null);assert.equal(ledger.summary().retainedSnapshots,4);
 }finally{ledger?.close();await rm(dir,{recursive:true,force:true});}
});
test('hashes are based on bytes not title, URL or filename',()=>{
 assert.equal(pictureIdentity(Buffer.from('same')),pictureIdentity(Buffer.from('same')));assert.notEqual(pictureIdentity(Buffer.from('same')),pictureIdentity(Buffer.from('other')));
});
test('bounded download rejects both declared and undeclared oversize',async()=>{
 await assert.rejects(boundedPictureBody(new Response('12345',{headers:{'content-length':'5'}}),4),/UNSUPPORTED/);
 await assert.rejects(boundedPictureBody(new Response('12345'),4),/UNSUPPORTED/);
 assert.equal((await boundedPictureBody(new Response('1234'),4)).toString(),'1234');
});
