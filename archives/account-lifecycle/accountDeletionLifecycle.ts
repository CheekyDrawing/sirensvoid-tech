import { prisma } from '@/lib/prisma';
import Database from 'better-sqlite3';
import { getVaultSearchIndexPath } from '@/lib/vaultSearchIndex';
import { setLifecycleVisibility, deletionEmailKey, installLifecycleSearchVisibility, lifecycleOwnerKey } from '@/lib/accountDeletionVisibility';
export const RECOVERY_MS=30*24*60*60*1000;
export type DeletionState={userId:string;profileId:string;status:string;requestedAt:Date;deleteAfter:Date;previousProfileJson:string;postsJson:string;mediaIdsJson:string;ticketId:string|null;completedAt?:Date|null};
export function canRecoverDeletion(status:string,deadline:Date,now=new Date()){return status==='PENDING'&&now.getTime()<deadline.getTime();}
async function locked<T>(userId:string,fn:(tx:any)=>Promise<T>){return prisma.$transaction(async tx=>{await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',userId);return fn(tx);},{timeout:30000,maxWait:10000});}
export async function readDeletionState(userId:string,tx:any=prisma):Promise<DeletionState|null>{const rows=await tx.$queryRawUnsafe('SELECT * FROM "AccountDeletionLifecycle" WHERE "userId"=$1',userId);return rows[0]||null;}
export async function reservedDeletionEmail(email:string):Promise<DeletionState|null>{
 let key:string;try{key=deletionEmailKey(email);}catch(e:any){
  if(e.code!=='ENOENT')throw e;
  const active=await prisma.$queryRawUnsafe<any[]>('SELECT count(*)::int AS n FROM "AccountDeletionLifecycle" WHERE status IN (\'PENDING\',\'RESTORING\',\'PURGING\',\'BLOCKED\')');
  if(!active[0].n)return null;throw Error('EMAIL_RESERVATION_KEY_UNAVAILABLE');
 }
 const rows=await prisma.$queryRawUnsafe<DeletionState[]>('SELECT * FROM "AccountDeletionLifecycle" WHERE "emailKey"=$1 AND status IN (\'PENDING\',\'RESTORING\',\'PURGING\',\'BLOCKED\')',key);return rows[0]||null;
}
function mediaDatabase(){const db=new Database(getVaultSearchIndexPath(),{fileMustExist:true});db.pragma('busy_timeout=5000');return db;}
export function applySearchVisibility(userId:string,ids:string[],hide:boolean){
 const db=mediaDatabase();try{
  installLifecycleSearchVisibility(db,lifecycleOwnerKey(userId),ids,hide);
 }finally{db.close();}
}
async function ownedMedia(profile:any,tx:any){
 const db=mediaDatabase();try{
  const ids=new Set<string>((db.prepare('SELECT id FROM member_uploads WHERE lower(handle)=lower(?)').all(profile.handle) as any[]).map(row=>row.id));
  // Site-first uploads also keep explicit uploader provenance in the catalogue.
  for(const row of db.prepare("SELECT id FROM media WHERE lower(COALESCE(json_extract(payload,'$.submitterHandle'),''))=lower(?) OR lower(COALESCE(json_extract(payload,'$.attribution.uploaderHandle'),''))=lower(?)").all(profile.handle,profile.handle) as any[])ids.add(row.id);
  const media=await tx.media.findMany({where:{profileId:profile.id},select:{url:true,originalUrl:true}}),candidates=new Set<string>();
  for(const row of media)for(const ref of [row.url,row.originalUrl])try{const u=new URL(ref,'https://sirensvoid.com');if(u.origin==='https://sirensvoid.com'&&u.pathname==='/api/media/file'&&u.searchParams.get('id'))candidates.add(u.searchParams.get('id')!);}catch{}
  for(const id of candidates){
   if(ids.has(id))continue;
   // A shared URL is not ownership of the underlying file. Keep another
   // member's or the feeder's original visible when this account deactivates.
   if(db.prepare('SELECT id FROM media WHERE id=?').get(id))continue;
   const original=await tx.media.findFirst({where:{OR:[{url:{contains:id}},{originalUrl:{contains:id}}]},orderBy:[{createdAt:'asc'},{id:'asc'}],select:{profileId:true}});
   if(original?.profileId===profile.id)ids.add(id);
  }
  return [...ids];
 }finally{db.close();}
}
export async function scheduleAccountDeletion(userId:string){
 const row=await locked(userId,async tx=>{
  const previous=await readDeletionState(userId,tx);if(previous&&['PENDING','RESTORING','PURGING','BLOCKED'].includes(previous.status))return previous;
  await tx.$queryRawUnsafe('SELECT id FROM "Profile" WHERE "userId"=$1 FOR UPDATE',userId);
  const profile=await tx.profile.findUnique({where:{userId},include:{user:{select:{email:true}}}});if(!profile||profile.role!=='USER')throw Error('STAFF_ACCOUNT_CONTACT_SUPPORT');
  const ids=await ownedMedia(profile,tx),posts=await tx.post.findMany({where:{profileId:profile.id},select:{id:true,state:true}});
  const mirrors=ids.length?await tx.media.findMany({where:{id:{in:ids},profile:{handle:'voidfeeder',role:'BOT'}},select:{post:{select:{id:true,state:true,media:{select:{id:true}}}}}}):[];
  for(const row of mirrors)if(row.post&&row.post.media.every((m:any)=>ids.includes(m.id))&&!posts.some((p:any)=>p.id===row.post.id))posts.push({id:row.post.id,state:row.post.state});
  const now=new Date(),deadline=new Date(now.getTime()+RECOVERY_MS),snapshot=JSON.stringify({state:profile.state,isBanned:profile.isBanned,bannedUntil:profile.bannedUntil,banReason:profile.banReason,allowDMs:profile.allowDMs,dmsEnabled:profile.dmsEnabled,allowNotifications:profile.allowNotifications,allowPushNotifications:profile.allowPushNotifications});
  const reservations=await tx.$queryRawUnsafe('SELECT count(*)::int AS n FROM "AccountDeletionLifecycle" WHERE status IN (\'PENDING\',\'RESTORING\',\'PURGING\',\'BLOCKED\')');
  const emailKey=deletionEmailKey(profile.user.email,reservations[0].n===0);
  await tx.$executeRawUnsafe('INSERT INTO "AccountDeletionLifecycle" ("userId","profileId",status,"requestedAt","deleteAfter","previousProfileJson","postsJson","mediaIdsJson","emailKey") VALUES ($1,$2,\'PENDING\',$3,$4,$5,$6,$7,$8) ON CONFLICT ("userId") DO UPDATE SET status=\'PENDING\',"requestedAt"=EXCLUDED."requestedAt","deleteAfter"=EXCLUDED."deleteAfter","updatedAt"=now(),"completedAt"=NULL,"previousProfileJson"=EXCLUDED."previousProfileJson","postsJson"=EXCLUDED."postsJson","mediaIdsJson"=EXCLUDED."mediaIdsJson","emailKey"=EXCLUDED."emailKey","ticketId"=NULL,error=NULL',userId,profile.id,now,deadline,snapshot,JSON.stringify(posts),JSON.stringify(ids),emailKey);
  await tx.profile.update({where:{id:profile.id},data:{state:'DEACTIVATED',isBanned:true,bannedUntil:null,banReason:'SELF_DELETION_30_DAY',allowDMs:false,dmsEnabled:false,allowNotifications:false,allowPushNotifications:false}});
  await tx.post.updateMany({where:{id:{in:posts.map((p:any)=>p.id)},state:{not:'DELETED'}},data:{state:'DEACTIVATED'}});
  await tx.session.deleteMany({where:{userId}});
  return (await readDeletionState(userId,tx))!;
 });
 // Recheck under the same account lock: a concurrent verified login may have
 // cancelled deletion after the database commit but before media hiding.
 return locked(userId,async tx=>{
  const current=(await readDeletionState(userId,tx))!;
  if(current.status==='PENDING'){await setLifecycleVisibility(userId,JSON.parse(current.mediaIdsJson),true);applySearchVisibility(userId,JSON.parse(current.mediaIdsJson),true);}
  return current;
 });
}
// Call only AFTER a valid email OTP has been consumed. Existing cookies and
// merely requesting an email code must never cancel a deletion.
export async function recoverAfterVerifiedLogin(userId:string){
 const result=await locked(userId,async tx=>{
  const row=await readDeletionState(userId,tx);if(!row||['REACTIVATED','COMPLETE'].includes(row.status))return false;
  if(!canRecoverDeletion(row.status,new Date(row.deleteAfter)))throw Error('ACCOUNT_DELETION_IN_PROGRESS');
  await tx.$queryRawUnsafe('SELECT id FROM "Profile" WHERE "userId"=$1 FOR UPDATE',userId);
  const original=JSON.parse(row.previousProfileJson),current=await tx.profile.findUnique({where:{id:row.profileId}});if(!current)throw Error('ACCOUNT_DELETION_IN_PROGRESS');
  // Preserve a moderation decision made during the recovery window.
  const restore={...original};
  if(current.banReason!=='SELF_DELETION_30_DAY'){delete restore.isBanned;delete restore.bannedUntil;delete restore.banReason;}
  if(restore.bannedUntil)restore.bannedUntil=new Date(restore.bannedUntil);
  if(current.state!=='DEACTIVATED')delete restore.state;
  await tx.profile.update({where:{id:row.profileId},data:restore});
  for(const post of JSON.parse(row.postsJson))await tx.post.updateMany({where:{id:post.id,state:'DEACTIVATED'},data:{state:post.state}});
  await tx.$executeRawUnsafe('UPDATE "AccountDeletionLifecycle" SET status=\'REACTIVATED\',"updatedAt"=now() WHERE "userId"=$1',userId);
  return true;
 });
 await locked(userId,async tx=>{
  const row=await readDeletionState(userId,tx);
  if(row?.status==='REACTIVATED'&&!row.completedAt){
   applySearchVisibility(userId,JSON.parse(row.mediaIdsJson),false);await setLifecycleVisibility(userId,[],false);
   await tx.$executeRawUnsafe('UPDATE "AccountDeletionLifecycle" SET "completedAt"=now(),"previousProfileJson"=\'{}\',"postsJson"=\'[]\',"mediaIdsJson"=\'[]\' WHERE "userId"=$1 AND status=\'REACTIVATED\'',userId);
  }
 });
 return result;
}
export async function reconcileLifecycleVisibility(){
 const rows=await prisma.$queryRawUnsafe<DeletionState[]>('SELECT * FROM "AccountDeletionLifecycle" WHERE status=\'PENDING\' OR (status=\'REACTIVATED\' AND "completedAt" IS NULL)');
 for(const row of rows)await locked(row.userId,async tx=>{
  const current=await readDeletionState(row.userId,tx);if(!current)return;
  if(current.status==='PENDING'){
   const profile=await tx.profile.findUnique({where:{id:current.profileId}});if(!profile)return;
   const ids=[...new Set([...JSON.parse(current.mediaIdsJson),...await ownedMedia(profile,tx)])] as string[];
   if(JSON.stringify(ids)!==current.mediaIdsJson)await tx.$executeRawUnsafe('UPDATE "AccountDeletionLifecycle" SET "mediaIdsJson"=$2 WHERE "userId"=$1',current.userId,JSON.stringify(ids));
   await setLifecycleVisibility(current.userId,ids,true);applySearchVisibility(current.userId,ids,true);
  }else if(current.status==='REACTIVATED'&&!current.completedAt){
   applySearchVisibility(current.userId,JSON.parse(current.mediaIdsJson),false);await setLifecycleVisibility(current.userId,[],false);
   await tx.$executeRawUnsafe('UPDATE "AccountDeletionLifecycle" SET "completedAt"=now(),"previousProfileJson"=\'{}\',"postsJson"=\'[]\',"mediaIdsJson"=\'[]\' WHERE "userId"=$1 AND status=\'REACTIVATED\'',current.userId);
  }
 });
}
export async function claimDueDeletion(){
 const due=await prisma.$queryRawUnsafe<DeletionState[]>('SELECT * FROM "AccountDeletionLifecycle" WHERE status=\'PENDING\' AND "deleteAfter"<=now() ORDER BY "deleteAfter" LIMIT 1');if(!due[0])return null;
 return locked(due[0].userId,async tx=>{
  const rows=await tx.$queryRawUnsafe('UPDATE "AccountDeletionLifecycle" SET status=\'PURGING\',"updatedAt"=now() WHERE "userId"=$1 AND status=\'PENDING\' AND "deleteAfter"<=now() RETURNING *',due[0].userId);
  return (rows[0]||null) as DeletionState|null;
 });
}
