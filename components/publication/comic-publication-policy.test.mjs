import test from 'node:test';
import assert from 'node:assert/strict';
import { selectComicPublications, comicPublicationFailure } from './comic-publication-policy.mjs';
const now = Date.parse('2026-10-12T16:00:00Z');
const old = { id: 'old', kind: 'comic', status: 'candidate', createdAt: '2026-10-12T12:00:00Z', pages: Array(105).fill('page') };
test('old long comics and due retries are not starved by fresh short items', () => {
  assert.deepEqual(selectComicPublications([{...old,id:'new',createdAt:'2026-10-12T15:59:00Z',pages:['page']},{...old,error:'Recovered automatically'}],{now,limit:1}).map(x=>x.id),['old']);
});
test('preserves safety, owner rejection, publication and bounded retry exclusions', () => {
  const blocked=[{reject:'owner rejection'},{siteUrl:'/comics/already'},{publicationRetryExhausted:true},{nextPublishAttemptAt:'invalid'},{nextPublishAttemptAt:'2026-10-13T00:00:00Z'},{status:'rejected'},{kind:'story'},{id:'unsafe'}];
  assert.equal(selectComicPublications(blocked.map(x=>({...old,...x})),{now,safetyReject:x=>x.id==='unsafe'}).length,0);
});
test('stale uncertain claims get reconciliation first, fresh claims stay untouched',()=>{
  const stale={...old,id:'stale',status:'publishing',publishClaimedAt:'2026-10-12T15:50:00Z'};
  assert.deepEqual(selectComicPublications([old,stale,{...stale,id:'fresh',publishClaimedAt:'2026-10-12T15:59:00Z'}],{now}).map(x=>x.id),['stale','old']);
});
test('temporary refresh failure retries without declaring unsafe',()=>{
  const result=comicPublicationFailure(old,'COMIC_FULL_SOURCE_REFRESH_FAILED',{now});
  assert.equal(result.status,'candidate'); assert.equal(result.reject,''); assert.equal(result.publicationFailureKind,'technical-retry');
  assert.equal(result.nextPublishAttemptAt,'2026-10-12T16:10:00.000Z');
});
test('unknown errors and exhausted retries stop for inspection, not approval',()=>{
  for(const [item,error] of [[old,'UNKNOWN_SERVER_RESPONSE'],[{...old,publicationFailureCount:2},'fetch failed']]){
    const r=comicPublicationFailure(item,error,{now});assert.equal(r.publicationRetryExhausted,true);assert.equal(r.publicationFailureKind,'technical-hold');
    assert.equal(selectComicPublications([{...item,...r}],{now}).length,0);
  }
});
test('access restrictions and missing resources get long backoff',()=>{
  assert.equal(comicPublicationFailure(old,'COMIC_PAGE_DOWNLOAD_403',{now}).nextPublishAttemptAt,'2026-10-12T22:00:00.000Z');
  assert.equal(comicPublicationFailure(old,'HTTP 404',{now}).nextPublishAttemptAt,'2026-10-13T16:00:00.000Z');
});
test('explicit content rejection stays terminal even when text mentions timeout',()=>{
  assert.equal(comicPublicationFailure(old,'COMIC_VISUAL_SAFETY_REJECTED:timeout uncertain',{now,transientReview:true}).status,'rejected');
});
test('uncertain claim survives transport failure',()=>{
  assert.equal(comicPublicationFailure({...old,status:'publishing'},'fetch failed',{now}).status,'publishing');
});
test('late error never rolls back publication or owner rejection',()=>{
  for(const item of [{...old,siteUrl:'/comics/1'},{...old,status:'rejected'},{...old,status:'deleted'}])assert.deepEqual(comicPublicationFailure(item,'fetch failed',{now}),{});
});
test('batch never exceeds existing five-item bound',()=>{
  assert.equal(selectComicPublications(Array.from({length:20},(_,i)=>({...old,id:String(i)})),{now,limit:99}).length,5);
});
