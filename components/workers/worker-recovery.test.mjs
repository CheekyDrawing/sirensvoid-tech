import test from 'node:test';
import assert from 'node:assert/strict';
import { runFailClosedDeadline, withOwnedPage, canonicalRecoveryWaitStarted } from './worker-recovery.mjs';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
test('canonical deferrals preserve an overall processing ceiling', () => {
  const now=Date.now();
  assert.equal(canonicalRecoveryWaitStarted({},now),new Date(now).toISOString());
  const started=new Date(now-10*60_000).toISOString();
  assert.equal(canonicalRecoveryWaitStarted({canonicalRecoveryWaitStartedAt:started},now),started);
  assert.throws(()=>canonicalRecoveryWaitStarted({canonicalRecoveryWaitStartedAt:new Date(now-31*60_000).toISOString()},now),/PROCESSING_TIMEOUT/);
});
test('successful worker is not restarted', async () => {
  let restarted = false;
  assert.equal(await runFailClosedDeadline('test', async () => 42, 20, {terminate:()=>{restarted=true;}}), 42);
  await delay(30); assert.equal(restarted, false);
});
test('timed out work keeps ownership until it settles', async () => {
  let release; let finished = false; let restarted = false;
  const work = runFailClosedDeadline('test', () => new Promise(r=>{release=r;}), 5,
    {graceMs:100, terminate:()=>{restarted=true;}});
  const observed = work.catch(e=>{finished=true; return e;});
  await delay(20); assert.equal(finished, false);
  release(); assert.match((await observed).message, /WORKER_HARD_TIMEOUT/);
  await delay(110); assert.equal(restarted, false);
});
test('unsettled work triggers process recovery without releasing slot', async () => {
  let release; let restarted=false; let finished=false;
  const work=runFailClosedDeadline('test',()=>new Promise(r=>{release=r;}),5,
    {graceMs:10,terminate:()=>{restarted=true;}}).catch(e=>{finished=true;return e;});
  await delay(40); assert.equal(restarted,true); assert.equal(finished,false);
  release(); await work;
});
test('owned browser expiry cancels its own page and rejects late results', async () => {
  let release; let closes=0;
  const page={close:async()=>{closes++;release?.();}};
  await assert.rejects(withOwnedPage(async()=>page,async()=>new Promise(r=>{release=r;}),5),/OWNED_BROWSER_DEADLINE/);
  assert.ok(closes>0);
});
test('late page acquisition is closed without navigating', async () => {
  let ran=false;let closed=false;
  await assert.rejects(withOwnedPage(async()=>{await delay(20);return{close:async()=>{closed=true;}};},async()=>{ran=true;},5),/OWNED_BROWSER_DEADLINE/);
  assert.equal(ran,false);assert.equal(closed,true);
});
