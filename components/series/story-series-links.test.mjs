import test from 'node:test';
import assert from 'node:assert/strict';
import {numberedStoryTitle as describe,resolveObservedStorySeries as resolve,observedStoryLinks,storyAuthorIdentity} from './story-series-links.mjs';
const textOf=s=>s.replace(/<[^>]*>/g,' ').trim();
const seed='https://sexstories.com/story/6/work-six';
const byline='<div id="story_center_panel"><h2>Work Part 6</h2><a href="/profile12/Author">Author</a><!-- CONTENT -->';
const link=(n,title=`Work Part ${n}`)=>`<a href="/story/${n}/work-${n}">${title}</a>`;
function fixture({title='Work Part 6',html=byline,pages={}}={}) {
  const calls=[];
  return {calls,run:()=>resolve({html,sourceUrl:seed,descriptor:describe(title),textOf,loadHtml:async u=>{calls.push(u);if(!(u in pages))throw Error('HTTP_404');return pages[u]}})};
}
test('explicit numbering anywhere, Roman numerals and subtitles are recognised',()=>{
  for(const title of ['Work Part 6','Part 6 - Work','Work Ch. 6: Arrival','Work Chapter VI','Work Parts 6–8','Work Part Six','Work Part-6','Work Part #6'])assert.equal(describe(title).start,6);
  assert.equal(describe('Work Part 6 of 9').total,9);
  assert.equal(describe('Work Part 6 - Final Fantasy').final,false);
  assert.equal(describe('Work Part 6 - Finale').final,true);
  assert.equal(describe('Work Part 1000').numbered,true);
});
test('unnumbered title is standalone, not a guessed series from prose or bare digits',async()=>{
  assert.equal(describe('A Day - 6','part 1 of a series').numbered,false);
  assert.equal(describe('The best part is tomorrow').numbered,false);
  const f=fixture({title:'An ordinary story'});assert.deepEqual((await f.run()).urls,[seed]);assert.deepEqual(f.calls,[]);
});
test('Part 6 resolves all six through actual author links; voter profiles ignored',async()=>{
  const html=byline+'<a href="/profile99/Voter">Voter</a>';
  const page=Array.from({length:6},(_,i)=>link(i+1,`Work Part ${i+1} of 6`)).join('')+link(50,'Different Work Part 1');
  const f=fixture({html,pages:{'https://sexstories.com/profile12/Author':page}});
  const r=await f.run();assert.equal(r.urls.length,6);assert.equal(r.evidence.endProven,true);
  assert.equal(r.evidence.expectedParts,6);assert.deepEqual(f.calls,['https://sexstories.com/profile12/Author']);
  assert.equal(storyAuthorIdentity(html,seed,textOf),'sexstories.com/profile12');
});
test('missing parts report a gap and never request guessed chapter URLs',async()=>{
  const f=fixture({pages:{'https://sexstories.com/profile12/Author':link(1)+link(6,'Work Part 6 of 6')}});
  await assert.rejects(f.run(),e=>e.message==='STORY_SERIES_GAP_AT_2'&&e.seriesEvidence.parts.length===2);
  assert.equal(f.calls.length,1);
});
test('complete numbering without evidence of the end remains unproven',async()=>{
  const f=fixture({pages:{'https://sexstories.com/profile12/Author':Array.from({length:6},(_,i)=>link(i+1)).join('')}});
  await assert.rejects(f.run(),/END_UNPROVEN/);
});
test('only observed pagination is followed; no invented page 2',async()=>{
  const f=fixture({pages:{
    'https://sexstories.com/profile12/Author':link(1)+link(2)+link(3)+'<a href="/profile12/Author/2">Next</a>',
    'https://sexstories.com/profile12/Author/2':link(4)+link(5)+link(6,'Work Part 6 of 6')}});
  assert.equal((await f.run()).urls.length,6);assert.equal(f.calls.length,2);
});
test('conflicting totals and multiple URLs for the same numbered part are held',async()=>{
  const f=fixture({pages:{'https://sexstories.com/profile12/Author':link(1,'Work Part 1 of 5')+link(6,'Work Part 6 of 6')}});
  await assert.rejects(f.run(),/CONFLICTING_TOTALS/);
  const g=fixture({pages:{'https://sexstories.com/profile12/Author':link(1)+'<a href="/story/100/alternate">Work Part 1</a>'}});
  await assert.rejects(g.run(),/GAP_AT_2/);
});
test('external, credentialed, non-http and different-port links are excluded',()=>{
  const html=['https://elsewhere.test/story/1','http://127.0.0.1/story/1','https://user:pass@sexstories.com/story/1','https://sexstories.com:9000/story/1','javascript:alert(1)'].map(u=>`<a href="${u}">Work Part 1</a>`).join('');
  assert.deepEqual(observedStoryLinks(html,seed,textOf),[]);
});
test('formal index must contain the seed, not just a recommended series',async()=>{
  const f=fixture({html:'<a href="/series/1">Series</a>',pages:{'https://sexstories.com/series/1':link(1,'Unrelated Part 1 of 1')}});
  await assert.rejects(f.run(),/GAP_AT_1/);
});
test('formal index supports differing chapter subtitles with explicit ending',async()=>{
  const f=fixture({title:'Part 6 - Home',html:'<a href="/series/1">Series</a>',pages:{
    'https://sexstories.com/series/1':Array.from({length:6},(_,i)=>link(i+1,`Part ${i+1} - ${i===5?'Finale':'Chapter subtitle '+i}`)).join('')}});
  const r=await f.run();assert.equal(r.urls.length,6);assert.equal(r.evidence.formalIndex,true);
});
test('index access failure is surfaced without a bypass',async()=>{
  const f=fixture();await assert.rejects(f.run(),/HTTP_404/);assert.equal(f.calls.length,1);
});
