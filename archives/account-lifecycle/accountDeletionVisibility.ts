import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { withFileTransaction } from '@/lib/fileTransaction';
export const lifecycleRoot=path.join(process.cwd(),'storage/account-lifecycle');
const hiddenFile=path.join(lifecycleRoot,'hidden-media.json');
const hash=(v:string)=>crypto.createHash('sha256').update(v).digest('hex');
export const lifecycleOwnerKey=hash;
export const lifecycleUserMarker=(userId:string)=>path.join(lifecycleRoot,'users',hash(userId));
export function deletionEmailKey(email:string,create=false){
 const keyFile=path.join(lifecycleRoot,'email-reservation.key');
 if(create&&!fs.existsSync(keyFile)){
  fs.mkdirSync(lifecycleRoot,{recursive:true,mode:0o700});const temp=keyFile+'.'+crypto.randomUUID()+'.tmp',fd=fs.openSync(temp,'wx',0o600);
  try{fs.writeFileSync(fd,crypto.randomBytes(32));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{fs.linkSync(temp,keyFile);}catch(e:any){if(e.code!=='EEXIST')throw e;}finally{fs.unlinkSync(temp);}
 }
 const key=fs.readFileSync(keyFile);if(key.length!==32)throw Error('EMAIL_RESERVATION_KEY_UNAVAILABLE');
 return crypto.createHmac('sha256',key).update(email.trim().toLowerCase()).digest('hex');
}
export function lifecycleSessionBlocked(userId:string){return fs.existsSync(lifecycleUserMarker(userId));}
let cache:{mtime:number;ids:Set<string>;families:Set<string>}|null=null;
function family(raw:string){return path.basename(raw).replace(/-(?:thumb|poster|playback|hls-master)(?:\.[a-z0-9]+)?$/i,'').replace(/\.[a-z0-9]+$/i,'');}
export function deletionHiddenIds(){
 try{
  const mtime=fs.statSync(hiddenFile).mtimeMs;
  if(cache?.mtime===mtime)return cache;
  const rows=JSON.parse(fs.readFileSync(hiddenFile,'utf8')),ids=new Set<string>(Object.values(rows).flat() as string[]);
  cache={mtime,ids,families:new Set([...ids].map(family))};return cache;
 }catch(e:any){if(e.code!=='ENOENT')throw e;return {ids:new Set<string>(),families:new Set<string>()};}
}
export function deletionMediaHidden(id:string){const hidden=deletionHiddenIds();return hidden.ids.has(id)||hidden.families.has(family(id));}
export function withoutDeletionMedia<T extends {items:any[]}>(value:T):T{
 const hidden=deletionHiddenIds();if(!hidden.ids.size)return value;
 const items=value.items.filter(item=>!hidden.ids.has(String(item.id||item.filename||'')));
 if(items.length===value.items.length)return value;
 const output:any={...value,items};if(typeof output.total==='number')output.total=Math.max(0,output.total-(value.items.length-items.length));
 if(output.rails)output.rails=Object.fromEntries(Object.entries(output.rails).map(([k,ids]:any)=>[k,Array.isArray(ids)?ids.filter((id:string)=>!hidden.ids.has(id)):ids]));
 return output;
}
export async function setLifecycleVisibility(userId:string,ids:string[],hidden:boolean){
 await fsp.mkdir(path.dirname(lifecycleUserMarker(userId)),{recursive:true,mode:0o700});
 if(hidden)await fsp.writeFile(lifecycleUserMarker(userId),'Account deactivated; verified email login required for recovery.\n',{mode:0o600});
 await withFileTransaction(hiddenFile,async()=>{
  let rows:any={};try{rows=JSON.parse(await fsp.readFile(hiddenFile,'utf8'));}catch(e:any){if(e.code!=='ENOENT')throw e;}
  if(hidden)rows[hash(userId)]=ids;else delete rows[hash(userId)];
  const tmp=hiddenFile+'.'+crypto.randomUUID()+'.tmp';await fsp.writeFile(tmp,JSON.stringify(rows),{mode:0o600});await fsp.rename(tmp,hiddenFile);cache=null;
 });
 if(!hidden)await fsp.rm(lifecycleUserMarker(userId),{force:true});
}
export function installLifecycleSearchVisibility(db:any,ownerKey:string,ids:string[],hide:boolean){
 db.exec('CREATE TABLE IF NOT EXISTS account_deletion_hidden (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,previous_state TEXT NOT NULL)');
 db.exec("CREATE TRIGGER IF NOT EXISTS account_deletion_hide_insert AFTER INSERT ON media WHEN NEW.state='ACTIVE' AND EXISTS(SELECT 1 FROM account_deletion_hidden h WHERE h.id=NEW.id) BEGIN UPDATE media SET state='DEACTIVATED' WHERE id=NEW.id; END");
 db.exec("CREATE TRIGGER IF NOT EXISTS account_deletion_hide_update AFTER UPDATE OF state ON media WHEN NEW.state='ACTIVE' AND EXISTS(SELECT 1 FROM account_deletion_hidden h WHERE h.id=NEW.id) BEGIN UPDATE media SET state='DEACTIVATED' WHERE id=NEW.id; END");
 db.transaction(()=>{
  if(hide){const put=db.prepare("INSERT OR IGNORE INTO account_deletion_hidden(id,user_id,previous_state) VALUES(?,?,COALESCE((SELECT state FROM media WHERE id=?),'ACTIVE'))");const update=db.prepare("UPDATE media SET state='DEACTIVATED' WHERE id=? AND state='ACTIVE'");for(const id of ids){put.run(id,ownerKey,id);update.run(id);}}
  else{const rows=db.prepare('SELECT id,previous_state FROM account_deletion_hidden WHERE user_id=?').all(ownerKey) as any[];db.prepare('DELETE FROM account_deletion_hidden WHERE user_id=?').run(ownerKey);const update=db.prepare("UPDATE media SET state=? WHERE id=? AND state='DEACTIVATED'");for(const row of rows)update.run(row.previous_state,row.id);}
 })();
}
export function seedLifecycleSearchVisibility(db:any){
 let rows:any={};try{rows=JSON.parse(fs.readFileSync(hiddenFile,'utf8'));}catch(e:any){if(e.code!=='ENOENT')throw e;}
 for(const [key,ids]of Object.entries(rows))installLifecycleSearchVisibility(db,key,ids as string[],true);
}
