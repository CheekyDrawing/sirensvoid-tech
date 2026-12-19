if (process.env.SV_RESTORE_ARCHIVED_RUNTIME !== "1") throw new Error("ARCHIVED_RUNTIME_DISABLED: read the archive README before restoring this integration.");
// Operator-only, ticket-bound account erasure. Default is read-only planning.
// Run from the web root with its environment and existing tsx runtime.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import Database from 'better-sqlite3';
import {prisma} from './lib/prisma';
import {withFileTransaction} from './lib/fileTransaction';
import {getSirensVaultIndexPath,getSirensVaultMediaRoot,getSirensVaultSiteMediaRoot} from './lib/sirensVaultIndex';
import {getVaultSearchIndexPath} from './lib/vaultSearchIndex';
import {scrubErasureStore} from './lib/accountErasureStores';

const root=process.cwd(),stateRoot=path.join(root,'storage','account-erasure');
const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"';
const hash=(s:string)=>crypto.createHash('sha256').update(s).digest('hex');
const ownerColumn=/^(user_?id|profile_?id|senderProfileId|ownerProfileId|creatorProfileId|buyerProfileId|viewerProfileId|followerId|followingId|fromProfileId|toProfileId|blockerProfileId|blockedProfileId|blockedId|blockerId|authorProfileId|reporterProfileId|handle|email)$/i;
const supported=new Set(['AppActivity','AppPreference','CampaignProfile','Follow','Like','Media','Notification','PostChatMessage','Profile','RevenueEvent','SV_PatreonWebhookReview','Session','User','VoidExpEvent','VoidExpWalletEvent','Comment','CommentLike','Post','PostLike','SavedPost','PushSubscription','ProfileBlock','ChatMember','ChatMessage','ChatMessageBurn','ChatMessageReaction','ChatPinnedMedia','DmMessage','DmParticipant','SirenMemory','SirenChatMessage','EmailMarketingPreference','EmailMarketingConsentEvent','EmailMarketingUnsubscribeToken','SV_PatreonOAuthState']);
const terminal=(s:any)=>String(s||'').toUpperCase();
// Artist-profile settings are owned account metadata, not a shared publication
// or a payment record. They follow the same erasure policy as the profile.
supported.add('ArtistProgramme');
function owned(o:any,identity:any){return o&&typeof o==='object'&&Object.entries(o).some(([k,v])=>ownerColumn.test(k)&&identity.values.includes(String(v)));}
function scrub(value:any,identity:any,mediaIds:Set<string>):any{
 return scrubErasureStore(value,identity.values,mediaIds);
}
async function atomic(file:string,value:any){const tmp=file+'.erasure-'+crypto.randomBytes(6).toString('hex');await fs.writeFile(tmp,JSON.stringify(value)+'\n',{mode:0o600});await fs.rename(tmp,file);}
async function tables(){return prisma.$queryRawUnsafe<any[]>(`SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND data_type IN ('text','character varying') ORDER BY table_name,ordinal_position`);}
function groups(cols:any[]){const by:Record<string,string[]>={};for(const c of cols)(by[c.table_name]??=[]).push(c.column_name);return by;}
function predicate(table:string,columns:string[]){const cc=columns.filter(c=>ownerColumn.test(c)||(['User','Profile'].includes(table)&&c==='id'));return cc.length?cc.map(c=>quote(c)+'::text = ANY($1::text[])').join(' OR '):'';}
async function plan(identity:any,previousIds:string[]=[],trustedMirrorIds:string[]=[]){
 const by=groups(await tables()),records:any[]=[],blockers:string[]=[];
 for(const [table,columns]of Object.entries(by)){
  // The lifecycle reservation and restore-suppression controller outlive the
  // live account. It contains no email and is finalised by its own worker.
  if(table==='AccountDeletionLifecycle')continue;
  const where=predicate(table,columns);if(!where)continue;
  const rows=await prisma.$transaction(async tx=>{await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');await tx.$executeRawUnsafe("SET LOCAL statement_timeout='4s'");return tx.$queryRawUnsafe<any[]>('SELECT count(*)::int AS n FROM '+quote(table)+' WHERE '+where,identity.values);},{timeout:6000});
  if(rows[0].n){records.push({table,count:rows[0].n,where});if(!supported.has(table))blockers.push('Needs explicit erasure policy: '+table);}
 }
 const search=new Database(getVaultSearchIndexPath(),{readonly:true,fileMustExist:true});let vault:any[];
 try{
  const receipts=search.prepare('SELECT payload FROM member_uploads WHERE lower(handle)=lower(?)').all(identity.handle) as any[];
  const originals=search.prepare("SELECT payload FROM media WHERE lower(COALESCE(json_extract(payload,'$.submitterHandle'),''))=lower(?) OR lower(COALESCE(json_extract(payload,'$.attribution.uploaderHandle'),''))=lower(?)").all(identity.handle,identity.handle) as any[];
  vault=[...new Map([...receipts,...originals].map(r=>{const item=JSON.parse(r.payload);return [item.id,item];})).values()];
 }finally{search.close();}
 const provenOriginals=new Set<string>([...vault.map(x=>String(x.id)),...trustedMirrorIds]);
 const media=await prisma.media.findMany({where:{profileId:identity.profileId},select:{id:true,url:true,originalUrl:true,dataJson:true}});
 const ids=new Set<string>([...previousIds,...vault.map(x=>String(x.id))]);
 const refs:string[]=[identity.avatarUrl,identity.bannerUrl,...vault.flatMap(x=>[x.id,x.filename,x.filePath,x.sourcePath,x.url,x.posterUrl,x.thumbUrl]),...media.flatMap(x=>[x.url,x.originalUrl])].filter(Boolean);
 for(const ref of refs){try{const u=new URL(ref,'https://sirensvoid.com');if(u.pathname==='/api/media/file'){const id=u.searchParams.get('id');if(id)ids.add(id);}}catch{}}
 for(const x of vault)if(x.evidenceSavedPath||x.retentionMode==='evidence'||x.storageLane==='evidence-hold')blockers.push('Media has an evidence hold');
 const relatedIds=[...identity.values,...ids,...media.map(m=>m.id)],mirrors:any[]=[];
 for(const id of ids){
  const shared=await prisma.media.findMany({where:{profileId:{not:identity.profileId},OR:[{url:{contains:id}},{originalUrl:{contains:id}}]},include:{profile:{select:{handle:true,role:true}},post:{select:{id:true,media:{select:{id:true}}}}}});
  for(const ref of shared){
   // Vault publishing creates a second record under the site's feeder bot.
   // Only exact upload IDs with a wholly matching bot post are its mirrors;
   // ordinary members' shared references still require manual review.
   const mirror=provenOriginals.has(id)&&ref.id===id&&ref.profile?.handle==='voidfeeder'&&String(ref.profile?.role)==='BOT'&&ref.post&&ref.post.media.length>0&&ref.post.media.every(m=>provenOriginals.has(m.id));
   if(mirror)mirrors.push({id:ref.id,postId:ref.post!.id});else blockers.push('Shared media reference requires manual review');
  }
 }
 const holds=await prisma.legalHold.count({where:{status:'ACTIVE',OR:[{targetId:{in:relatedIds}},...identity.values.slice(0,2).map((v:string)=>({flagsJson:{contains:v}}))]}});if(holds)blockers.push('Active legal hold requires review');
 const creator=JSON.parse(await fs.readFile(path.join(root,'data','sv_creator_content.json'),'utf8'));
 if((creator.items||[]).some((x:any)=>owned(x,identity)))blockers.push('Creator publication needs explicit rights and shared-content review');
 return {records,blockers:[...new Set(blockers)],vault,refs,mediaIds:[...ids],mirrors,columns:by};
}
async function jsonCleanup(file:string,identity:any,ids:Set<string>){
 try{await withFileTransaction(file,async()=>{const raw=await fs.readFile(file,'utf8'),value=JSON.parse(raw),next=JSON.stringify(scrub(value,identity,ids))+'\n';if(next!==JSON.stringify(value)+'\n'){if(await fs.readFile(file,'utf8')!==raw)throw Error('Store changed: '+path.basename(file));await atomic(file,JSON.parse(next));}});}catch(e:any){if(e.code!=='ENOENT')throw e;}
}
function safeId(id:string){return id.length>=12&&id.length<=250&&id===path.basename(id)&&/^[a-zA-Z0-9._-]+$/.test(id)&&!id.includes('..');}
async function mediaCleanup(ids:string[]){
 const roots=[getSirensVaultMediaRoot(),getSirensVaultSiteMediaRoot(),'/var/www/sirensvoid/uploads/media','/var/cache/sirensvoid-hot-media'];let removed=0;
 for(const base of [...new Set(roots)]){
  const canonical=await fs.realpath(base);if(canonical==='/'||canonical===root)throw Error('Unsafe media root');
  for(const id of ids){if(!safeId(id))throw Error('Unsafe media identity');const stem=id.replace(/\.[^.]+$/,'');
   for(const name of [id,...['-poster.jpg','-thumb.jpg','-playback.mp4','-hls-master.m3u8'].map(s=>stem+s)]){
    const file=path.join(canonical,name);if(path.dirname(file)!==canonical)throw Error('Unsafe file');
    try{const st=await fs.lstat(file);if(st.isSymbolicLink()||!st.isFile())throw Error('Unexpected media path type');await fs.unlink(file);removed++;}catch(e:any){if(e.code!=='ENOENT')throw e;}
   }
  }
 }
 return removed;
}
function sqliteCleanup(file:string,identity:any,ids:string[],execute:boolean){
 const sql=new Database(file,{readonly:!execute,fileMustExist:true});const summary:any[]=[];
 try{sql.pragma('busy_timeout = 5000');if(execute)sql.pragma('secure_delete = ON');
  const names=sql.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as any[];
  const work=()=>{for(const {name,sql:ddl}of names){if((/CREATE VIRTUAL TABLE/i.test(ddl||'')&&name!=='media_fts')||/_(?:data|idx|content|docsize|config)$/.test(name))continue;
   const cols=(sql.prepare('PRAGMA table_info('+quote(name)+')').all() as any[]).map(c=>c.name),owner=cols.filter(c=>ownerColumn.test(c));
   const values:any[]=[];const checks=owner.map(c=>{values.push(...identity.values);return quote(c)+' IN ('+identity.values.map(()=>'?').join(',')+')';});
   if(ids.length&&cols.includes('id')&&['items','media','media_fts','media_category','member_uploads','vip_inventory'].includes(name)){checks.push('id IN ('+ids.map(()=>'?').join(',')+')');values.push(...ids);}
   if(!checks.length)continue;const where=checks.join(' OR '),n=(sql.prepare('SELECT count(*) n FROM '+quote(name)+' WHERE '+where).get(...values) as any).n;
   if(n){summary.push({table:name,count:n});if(execute)sql.prepare('DELETE FROM '+quote(name)+' WHERE '+where).run(...values);}
  }};
  if(execute)sql.transaction(work)();else work();return summary;
 }finally{sql.close();}
}
async function run(){
 const ticketId=process.argv[process.argv.indexOf('--ticket')+1];if(!/^SUP-\d{8}-[A-Fa-f0-9]{6}$/.test(ticketId||''))throw Error('Valid --ticket is required');
 const execute=process.argv.includes('--execute'),ticketFile=path.join(root,'storage/support/tickets',ticketId+'.json');
 const ticket=JSON.parse(await fs.readFile(ticketFile,'utf8'));
 if(ticket.category!=='data_rights'||!/account deletion request/i.test(ticket.message))throw Error('Not an account-deletion request');
 if(!['OPEN','APPROVED'].includes(ticket.status))throw Error('Request is not open/approved');
 const p:any=await prisma.profile.findUnique({where:{id:ticket.profileId},include:{user:true}});
 if(!p||p.handle!==ticket.handle||p.user.email!==ticket.email||p.role!=='USER')throw Error('Identity changed, missing, or protected account');
 const identity={profileId:p.id,userId:p.userId,handle:p.handle,email:p.user.email,avatarUrl:p.avatarUrl,bannerUrl:p.bannerUrl,values:[p.id,p.userId,p.handle,p.user.email]};
 await fs.mkdir(stateRoot,{recursive:true,mode:0o700});await fs.chmod(stateRoot,0o700);
 const jobFile=path.join(stateRoot,hash(ticketId)+'.json');
 return withFileTransaction(jobFile,async()=>{
  let previous:any=null;
  try{previous=JSON.parse(await fs.readFile(jobFile,'utf8'));}catch(e:any){if(e.code!=='ENOENT')throw e;}
  if(previous){
   if(!process.argv.includes('--resume-reviewed'))throw Error('Existing erasure journal requires residual review; do not overwrite it or blindly restart');
   if(previous.identity?.userId!==identity.userId||previous.identity?.profileId!==identity.profileId||!['media','structured-stores','database'].includes(previous.phase))throw Error('Journal identity/phase requires manual investigation');
  }
  const inventory=await plan(identity,previous?.mediaIds||[],previous?.mirrors?.map((m:any)=>m.id)||[]);const sqliteFiles=(await fs.readdir(path.join(root,'data'))).filter(n=>n.endsWith('.sqlite')).map(n=>path.join(root,'data',n));sqliteFiles.push(getVaultSearchIndexPath());
  const sqlite=sqliteFiles.map(f=>({file:f,rows:sqliteCleanup(f,identity,inventory.mediaIds,false)})).filter(x=>x.rows.length);
  const summary={ticketId,account:p.handle,database:inventory.records.map(({table,count}:any)=>({table,count})),vaultUploads:inventory.vault.length,botMirrors:inventory.mirrors.length,sqlite,blockers:inventory.blockers};console.log(JSON.stringify({plan:summary,execute}));
 if(!execute)return;if(inventory.blockers.length)throw Error('ERASURE_BLOCKED: '+inventory.blockers.join('; '));
 const mount=execFileSync('/usr/bin/findmnt',['-T','/mnt/svbox','-n','-o','FSTYPE'],{encoding:'utf8'}).trim();
 if(!['fuse.sshfs','nfs','nfs4','cifs'].includes(mount))throw Error('Remote storage must be mounted before erasure');
  // Do not accept writes under an old session while the independently verified
  // file/canonical-store phases run. The marker is checked by session.ts.
  const marker=path.join(stateRoot,'blocked-'+hash(identity.userId));await fs.writeFile(marker,'Account erasure in progress or completed\n',{mode:0o600});
  await prisma.session.deleteMany({where:{userId:identity.userId}});
  const job:any=previous||{version:1,ticketId,startedAt:new Date().toISOString(),identity,mediaIds:inventory.mediaIds,mirrors:inventory.mirrors,counts:{}};
  if(previous){job.reviewedResumptions||=[];job.reviewedResumptions.push({at:new Date().toISOString(),fromPhase:previous.phase});}
  job.phase='media';await atomic(jobFile,job);
  // Erase the exact file family and update each structured store once. Calling
  // the per-item publishing delete helper repeatedly rebuilds the entire Vault
  // index and launches overlapping directory sweeps, making larger accounts time out.
  job.counts.files=await mediaCleanup(inventory.mediaIds);job.phase='structured-stores';await atomic(jobFile,job);
  const vaultRoot=path.dirname(getSirensVaultIndexPath()),ids=new Set<string>(inventory.mediaIds);
  for(const file of [getSirensVaultIndexPath(),path.join(vaultRoot,'public-index.json'),path.join(vaultRoot,'api-fast-snapshot.json'),path.join(vaultRoot,'interactions.json'),path.join(root,'data/sv_creator_content.json')])await jsonCleanup(file,identity,ids);
  const shards=path.join(vaultRoot,'lookup-shards');
  for(const name of await fs.readdir(shards))if(/^[a-zA-Z0-9_-]+\.json$/.test(name))await jsonCleanup(path.join(shards,name),identity,ids);
  // Remove historical overlay copies containing ownership metadata, then retain
  // only content-free deletion tombstones so imports cannot resurrect IDs.
  const overlay=path.join(vaultRoot,'fast-overlay.jsonl');await withFileTransaction(overlay,async()=>{const raw=await fs.readFile(overlay,'utf8');const kept=raw.split('\n').filter(line=>{try{const d=JSON.parse(line);return !owned(d.item||d,identity)&&!ids.has(String(d.item?.id||d.id||''));}catch{return Boolean(line);}});for(const id of ids)kept.push(JSON.stringify({generatedAt:new Date().toISOString(),item:{id,state:'DELETED',reviewState:'DELETED'}}));if(await fs.readFile(overlay,'utf8')!==raw)throw Error('Overlay changed during erasure');await fs.writeFile(overlay+'.erase',kept.join('\n')+'\n',{mode:0o600});await fs.rename(overlay+'.erase',overlay);});
  for(const f of sqliteFiles)sqliteCleanup(f,identity,inventory.mediaIds,true);
  job.phase='database';await atomic(jobFile,job);
  await prisma.$transaction(async tx=>{
   await tx.$executeRawUnsafe("SET LOCAL statement_timeout='15s'");
   if(inventory.mirrors.length){
    const mirrorIds=inventory.mirrors.map(m=>m.id),postIds=[...new Set(inventory.mirrors.map(m=>m.postId))];
    await tx.media.deleteMany({where:{id:{in:mirrorIds}}});
    await tx.post.updateMany({where:{id:{in:postIds}},data:{state:'DELETED',content:''}});
   }
   for(const r of inventory.records.filter((r:any)=>!['User','Profile'].includes(r.table)))await tx.$executeRawUnsafe('DELETE FROM '+quote(r.table)+' WHERE '+r.where,identity.values);
   await tx.$executeRawUnsafe('DELETE FROM "Profile" WHERE id=$1',identity.profileId);
   await tx.$executeRawUnsafe('DELETE FROM "MagicLoginCode" WHERE email=$1',identity.email);
   await tx.$executeRawUnsafe('DELETE FROM "User" WHERE id=$1',identity.userId);
  },{timeout:25000,maxWait:5000});
  const gone=!(await prisma.user.findUnique({where:{id:identity.userId}}))&&!(await prisma.profile.findUnique({where:{id:identity.profileId}}));if(!gone)throw Error('Account removal not verified');
  // The request is not called fully fulfilled until non-database residuals,
  // helper copies, providers and backup disposition are independently checked.
  job.phase='LIVE_ACCOUNT_REMOVED_RESIDUAL_REVIEW';job.liveAccountRemovedAt=new Date().toISOString();await atomic(jobFile,job);
  await withFileTransaction(ticketFile,async()=>{const current=JSON.parse(await fs.readFile(ticketFile,'utf8'));await atomic(ticketFile,{...current,status:'APPROVED',adminNote:'Live account removed. Residual/provider/backup erasure verification remains open; do not mark resolved yet.',updatedAt:new Date().toISOString()});});
  console.log(JSON.stringify({liveAccountRemoved:true,requestResolved:false,residualReviewRequired:true,job:path.basename(jobFile)}));
 });
}
run().catch(e=>{console.error(String(e?.message||'ERASURE_FAILED').slice(0,240));process.exitCode=1;}).finally(()=>prisma.$disconnect());
