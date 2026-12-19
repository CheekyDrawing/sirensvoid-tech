import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {AsyncLocalStorage} from 'node:async_hooks';

const held=new AsyncLocalStorage<Map<string,ChildProcessWithoutNullStreams>>();
// Kernel-owned Linux lock: automatically released on process exit/reboot.
// Never expire or steal a live writer's lock based on elapsed time.
export async function withFileTransaction<T>(file:string,action:()=>Promise<T>,timeoutMs=30_000):Promise<T>{
  const lock=path.resolve(file)+'.transaction-lock';
  const existing=held.getStore()?.get(lock);
  if(existing){if(existing.exitCode!==null||existing.killed)throw new Error('STORE_LOCK_LOST');return action()}
  await fs.mkdir(path.dirname(lock),{recursive:true});
  const child=spawn('/usr/bin/flock',['-x','-w',String(timeoutMs/1000),lock,process.execPath,'-e',
    "process.stdout.write('locked\\n');process.stdin.resume();process.stdin.on('end',()=>process.exit(0));"],{stdio:['pipe','pipe','pipe']});
  const exited=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  child.stdin.on('error',()=>{});
  let errorText='';child.stderr.on('data',data=>{errorText=(errorText+data).slice(-512)});
  try{
    await new Promise<void>((resolve,reject)=>{
      let output='';const failed=()=>reject(new Error('STORE_TRANSACTION_BUSY:'+errorText));
      child.once('error',reject);child.once('exit',failed);
      child.stdout.on('data',data=>{output+=data;if(output.includes('locked\n')){child.removeListener('exit',failed);resolve()}});
    });
    return await held.run(new Map([...(held.getStore()||[]),[lock,child]]),action);
  }finally{child.stdin.end();await exited}
}
