import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withFileTransaction } from './fileTransaction.ts';
const linux=process.platform==='linux';
const worker=fileURLToPath(new URL('./lock-worker.ts',import.meta.url));
test('kernel locks serialize independent writers',{skip:!linux},async()=>{
  const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'sv-lock-fixture-'));
  try{
    const file=path.join(scratch,'counter');await fs.writeFile(file,'0');
    await Promise.all(Array.from({length:4},()=>new Promise<void>((resolve,reject)=>{
      const child=spawn(process.execPath,['--experimental-strip-types',worker,file,'increment'],{stdio:['ignore','ignore','pipe']});
      let stderr='';child.stderr.on('data',data=>{stderr+=data;});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error(stderr)));
    })));
    assert.equal(await fs.readFile(file,'utf8'),'12');
  }finally{await fs.rm(scratch,{recursive:true,force:true});}
});
test('a dead writer releases its kernel lock',{skip:!linux},async()=>{
  const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'sv-lock-crash-fixture-'));
  try{
    const file=path.join(scratch,'counter');
    const child=spawn(process.execPath,['--experimental-strip-types',worker,file,'hold'],{stdio:['ignore','pipe','pipe']});
    await new Promise<void>((resolve,reject)=>{child.once('error',reject);child.stdout.once('data',()=>resolve());child.once('exit',()=>reject(Error('Worker exited before lock')));});
    const exited=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGKILL');await exited;
    await withFileTransaction(file,async()=>{await fs.writeFile(file,'recovered');},2000);
    assert.equal(await fs.readFile(file,'utf8'),'recovered');
  }finally{await fs.rm(scratch,{recursive:true,force:true});}
});
