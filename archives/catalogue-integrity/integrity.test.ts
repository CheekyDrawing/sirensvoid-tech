import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {withFileTransaction} from './lib/fileTransaction.ts';
import {storyIdentity,sameComicIdentity,distinctComicCards,distinctStoryCards} from './lib/publicationIdentity.ts';
const stage=process.cwd();
const scratch=syncFs.mkdtempSync(path.join(os.tmpdir(),'sv-integrity-fixtures-'));
process.chdir(scratch);
syncFs.mkdirSync('data');
const storePath=path.join(scratch,'data/sv_creator_content.json');
syncFs.writeFileSync(storePath,JSON.stringify({items:[],comments:{},reports:[],futureMetadata:'keep-me'}));
const store=require('./lib/creatorStore.ts');
const pages=Array.from({length:5},(_,i)=>`/fixtures/page-${i}.png`);
const comic={title:'Integrity fixture',description:'Neutral test fixture',tags:['test'],pages,canonical:{sourceId:'fixture-unique',clearanceState:'CLEARED' as const}};
test('full text identities ignore formatting and title but preserve complete endings',()=>{
 assert.equal(storyIdentity({body:'Hello\nworld',title:'One'}),storyIdentity({body:'Hello world',title:'Two'}));
 assert.notEqual(storyIdentity({body:'x'.repeat(500)+'first ending'}),storyIdentity({body:'x'.repeat(500)+'second ending'}));
 assert.notEqual(storyIdentity({body:'世界'}),storyIdentity({body:'你好'}));
 assert.notEqual(storyIdentity({body:'Same',parts:[{number:1,body:'First'}]}),storyIdentity({body:'Same',parts:[{number:1,body:'Second'}]}));
});
test('cover hashes alone cannot merge chapters',()=>{
 assert.equal(sameComicIdentity({contentHash:'cover',pages:['a']},{contentHash:'cover',pages:['b']}),false);
 assert.equal(sameComicIdentity({canonicalSourceId:'work',partNumber:1},{canonical:{sourceId:'work',partNumber:2}}),false);
 assert.equal(sameComicIdentity({pages},{pages}),true);
});
test('display grouping retains original records and distinguishes full page sets',()=>{
 const list=[{id:'a',pages},{id:'b',pages},{id:'c',pages:[...pages,'last']}];
 assert.equal(distinctComicCards(list).length,2);assert.equal(list.length,3);
 assert.equal(distinctStoryCards([{body:'Same'},{body:'Same'},{body:'Different'}]).length,2);
});
test('concurrent retries create one comic; interactions do not overwrite each other',async()=>{
 const results=await Promise.all(Array.from({length:8},()=>store.createComicItem(comic)));
 assert.equal(new Set(results.map(x=>x.id)).size,1);
 assert.equal(results.filter(x=>x.deduplicated).length,7);
 const id=results[0].id;
 await Promise.all(Array.from({length:5},()=>store.addLike(id)).concat(Array.from({length:5},()=>store.addView(id))));
 const item=await store.getItem(id);assert.equal(item?.likeCount,5);assert.equal(item?.viewCount,5);
 assert.equal(JSON.parse(await fs.readFile(storePath,'utf8')).futureMetadata,'keep-me');
});
test('stale snapshots cannot overwrite a newer writer',async()=>{
 const before=await store.readStore();const fresh=await store.readStore();await store.writeStore(fresh);
 // Byte-identical writes are safely equivalent; change a counter before testing stale CAS.
 fresh.items[0].viewCount++;await store.writeStore(fresh);
 await assert.rejects(store.writeStore(before),/STALE_WRITE/);
});
test('held item cannot be silently reapproved through retry',async()=>{
 const held=await store.readStore();held.items[0].clearanceState='QUARANTINED';await store.writeStore(held);
 await assert.rejects(store.createComicItem(comic),/PREVIOUSLY_HELD/);
});
test('missing/corrupt store fails without resetting to an empty catalogue',async()=>{
 const saved=await fs.readFile(storePath);await fs.rename(storePath,storePath+'.preserved');
 await assert.rejects(store.readStore());await assert.rejects(fs.access(storePath));
 await fs.writeFile(storePath,'{"items": null}');await assert.rejects(store.readStore(),/INVALID/);
 assert.equal(await fs.readFile(storePath,'utf8'),'{"items": null}');await fs.writeFile(storePath,saved);
});
function runWorker(args:string[]){return new Promise<void>((resolve,reject)=>{const p=spawn(process.execPath,['--import','tsx',path.join(stage,'lock-worker.ts'),...args],{cwd:stage,env:process.env,stdio:['ignore','pipe','pipe']});let err='';p.stderr.on('data',x=>err+=x);p.on('error',reject);p.on('exit',code=>code===0?resolve():reject(Error(err||`exit ${code}`)));})}
test('kernel lock serializes independent processes',async()=>{
 const file=path.join(scratch,'counter');await fs.writeFile(file,'0');
 await Promise.all(Array.from({length:4},()=>runWorker([file,'increment'])));
 assert.equal(await fs.readFile(file,'utf8'),'12');
});
test('dead worker releases its kernel lock',async()=>{
 const file=path.join(scratch,'crash-counter');
 const p=spawn(process.execPath,['--import','tsx',path.join(stage,'lock-worker.ts'),file,'hold'],{cwd:stage,stdio:['ignore','pipe','pipe']});
 await new Promise<void>((resolve,reject)=>{p.on('error',reject);p.stdout.once('data',()=>resolve());p.once('exit',()=>reject(Error('worker exited before lock')))});
 p.kill('SIGKILL');await new Promise(r=>p.once('exit',r));
 await withFileTransaction(file,async()=>{await fs.writeFile(file,'recovered')},2000);
 assert.equal(await fs.readFile(file,'utf8'),'recovered');
});
