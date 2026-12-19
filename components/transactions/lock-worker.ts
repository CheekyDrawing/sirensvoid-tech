import fs from 'node:fs/promises';
import {withFileTransaction} from './fileTransaction.ts';
const [file,mode]=process.argv.slice(2);
async function main(){
if(mode==='hold')await withFileTransaction(file,async()=>{console.log('held');await new Promise(()=>{})});
else for(let i=0;i<3;i++)await withFileTransaction(file,async()=>{const n=Number(await fs.readFile(file,'utf8'));await new Promise(r=>setTimeout(r,20));await fs.writeFile(file,String(n+1))});
}
main().catch(error=>{console.error(error);process.exitCode=1});
