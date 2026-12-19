import fs from 'node:fs/promises';
import {prisma} from './lib/prisma';
import {storyIdentity,STORY_IDENTITY_KIND} from './publicationIdentity-integrity-20261011';
async function main(){
 const ddl=await fs.readFile('/root/archive-integrity-deploy/publication-ledger.sql','utf8');
 for(const sql of ddl.split(';').map(x=>x.trim()).filter(Boolean))await prisma.$executeRawUnsafe(sql);
 const report=await prisma.$transaction(async tx=>{
   await tx.$executeRaw`SELECT pg_advisory_xact_lock(810211,1)`;
   const rows=await tx.post.findMany({where:{visibility:'STORY'},select:{id:true,content:true,state:true,createdAt:true},orderBy:[{createdAt:'asc'}]});
   rows.sort((a,b)=>Number(b.state==='ACTIVE')-Number(a.state==='ACTIVE'));
   const seen=new Set<string>();let invalid=0;const entries:Array<{key:string;record_id:string}>=[];
   for(const row of rows){
     let value:any;try{value=JSON.parse(String(row.content))}catch{invalid++;continue}
     if(!String(value?.body||'').trim()&&!value?.parts?.length){invalid++;continue}
     const key=storyIdentity(value);if(seen.has(key))continue;seen.add(key);
     entries.push({key,record_id:row.id});
   }
   const encoded=JSON.stringify(entries);
   const inserted=await tx.$executeRaw`INSERT INTO sv_publication_identity(kind,key,record_id) SELECT ${STORY_IDENTITY_KIND}, r.key, r.record_id FROM jsonb_to_recordset(${encoded}::jsonb) AS r(key text, record_id text) ON CONFLICT(kind,key) DO NOTHING`;
   return{scanned:rows.length,unique:seen.size,invalid,ledgerInserted:inserted,originalRowsModified:0};
 },{maxWait:10000,timeout:120000});
 console.log(JSON.stringify(report));await prisma.$disconnect();
}
main().catch(error=>{console.error(String(error?.message||error));process.exitCode=1});
