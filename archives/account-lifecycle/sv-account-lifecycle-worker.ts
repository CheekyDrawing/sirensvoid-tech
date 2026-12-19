if (process.env.SV_RESTORE_ARCHIVED_RUNTIME !== "1") throw new Error("ARCHIVED_RUNTIME_DISABLED: read the archive README before restoring this integration.");
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { prisma } from './lib/prisma';
import { reconcileLifecycleVisibility, claimDueDeletion, type DeletionState } from './lib/accountDeletionLifecycle';
import { createSupportTicketFromFormData, updateSupportTicketDecision } from './lib/supportStore';
import { readSupportWorkflow, supportWorkflowPath } from './lib/supportWorkflow';
import { withFileTransaction } from './lib/fileTransaction';
const exec=promisify(execFile);
async function workflow(row:DeletionState,status:string,note:string){
 if(!row.ticketId)return;
 await withFileTransaction(supportWorkflowPath(row.ticketId),async()=>{
  const state=await readSupportWorkflow(row.ticketId!);state.erasure={...state.erasure,status,note,origin:'SELF_SERVICE_30_DAY',actor:'system:account-deletion',deleteAfter:row.deleteAfter,updatedAt:new Date().toISOString()};
  const file=supportWorkflowPath(row.ticketId!),tmp=file+'.'+crypto.randomUUID()+'.tmp';await fs.writeFile(tmp,JSON.stringify(state),{mode:0o600});await fs.rename(tmp,file);
 });
}
async function accountGone(row:DeletionState){return !await prisma.user.count({where:{id:row.userId}})&&!await prisma.profile.count({where:{id:row.profileId}});}
async function main(){
 // The systemd service shares the support-worker flock. A PURGING row here
 // belongs to an interrupted previous process, never another running worker.
 const interrupted=await prisma.$queryRawUnsafe<DeletionState[]>('SELECT * FROM "AccountDeletionLifecycle" WHERE status=\'PURGING\'');
 for(const row of interrupted){
  let verified=false;
  if(row.ticketId)try{const journal=JSON.parse(await fs.readFile('storage/account-erasure/'+crypto.createHash('sha256').update(row.ticketId).digest('hex')+'.json','utf8'));verified=journal.phase==='LIVE_ACCOUNT_REMOVED_RESIDUAL_REVIEW'&&await accountGone(row);}catch{}
  await prisma.$executeRawUnsafe('UPDATE "AccountDeletionLifecycle" SET status=$2,"updatedAt"=now(),error=$3 WHERE "userId"=$1',row.userId,verified?'COMPLETE':'BLOCKED',verified?null:'Interrupted deletion requires review; no automatic destructive retry.');
  await workflow(row,verified?'RESIDUAL_REVIEW':'REVIEW_REQUIRED',verified?'Live account removal verified after interruption.':'Interrupted deletion requires review; it will not run again automatically.');
 }
 await reconcileLifecycleVisibility();
 const row=await claimDueDeletion();if(!row)return;
 try{
  const profile=await prisma.profile.findUnique({where:{id:row.profileId},include:{user:true}});if(!profile||profile.role!=='USER')throw Error('Protected or missing identity');
  const form=new FormData();for(const [key,value]of Object.entries({category:'data_rights',email:profile.user.email,handle:profile.handle,profileId:profile.id,pageUrl:'/profile/security',message:'Account deletion request. The member confirmed automatic permanent deletion after the 30-day recovery period.',notes:'Self-service consent recorded at '+new Date(row.requestedAt).toISOString()+'. Recovery deadline: '+new Date(row.deleteAfter).toISOString()}))form.set(key,value);
  const ticket=await createSupportTicketFromFormData(form);row.ticketId=ticket.id;
  await prisma.$executeRawUnsafe('UPDATE "AccountDeletionLifecycle" SET "ticketId"=$2,"updatedAt"=now() WHERE "userId"=$1',row.userId,ticket.id);
  await workflow(row,'DELETING','The 30-day recovery period ended; confirmed automatic account deletion is running.');
  const {stdout}=await exec(process.execPath,['--env-file=.env.local','node_modules/tsx/dist/cli.mjs','./sv-account-erasure.ts','--ticket',ticket.id,'--execute'],{cwd:process.cwd(),timeout:600000,maxBuffer:1024*1024});
  if(!stdout.split('\n').some(line=>{try{return JSON.parse(line).liveAccountRemoved===true;}catch{return false;}})||!await accountGone(row))throw Error('Removal outcome unconfirmed');
  await prisma.$executeRawUnsafe('UPDATE "AccountDeletionLifecycle" SET status=\'COMPLETE\',"completedAt"=now(),"updatedAt"=now(),"previousProfileJson"=\'{}\',"postsJson"=\'[]\',error=NULL WHERE "userId"=$1',row.userId);
  await workflow(row,'RESIDUAL_REVIEW','Live account removed automatically after 30 days. This email can now create a new account. Restricted backup/provider disposition remains tracked separately.');
 }catch{
  await prisma.$executeRawUnsafe('UPDATE "AccountDeletionLifecycle" SET status=\'BLOCKED\',"updatedAt"=now(),error=\'Automatic deletion stopped for review. Email remains reserved; do not reactivate or create a duplicate account.\' WHERE "userId"=$1',row.userId);
  await workflow(row,'REVIEW_REQUIRED','Automatic deletion stopped. Review legal holds, unsupported stores, identity and the private journal before continuing.');
  if(row.ticketId)await updateSupportTicketDecision({id:row.ticketId,status:'APPROVED',decisionBy:'system:account-deletion',adminNote:'The member requested automatic deletion and the recovery period has ended. Processing is blocked or uncertain. Account access and email reuse remain disabled. Review the private job before taking further action.'});
 }
}
export const lifecycleWorkerRun=main().catch(()=>{console.error('Account lifecycle worker needs review');process.exitCode=1}).finally(()=>prisma.$disconnect());
