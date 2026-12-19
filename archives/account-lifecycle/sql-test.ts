import crypto from 'node:crypto';
import { prisma } from '/var/www/sirensvoid/web/lib/prisma';
async function main(){
 const id='fixture-lifecycle-'+crypto.randomUUID(),rollback=Error('ROLLBACK_FIXTURE');let tested=false;
 try{await prisma.$transaction(async tx=>{
  const now=new Date(),deadline=new Date(+now+30*86400000);
  await tx.$executeRawUnsafe('INSERT INTO "AccountDeletionLifecycle" ("userId","profileId",status,"requestedAt","deleteAfter","previousProfileJson","postsJson","mediaIdsJson","emailKey") VALUES ($1,$2,\'PENDING\',$3,$4,\'{}\',\'[]\',\'[]\',$5)',id,'fixture-no-profile',now,deadline,crypto.createHash('sha256').update(id).digest('hex'));
  const rows:any[]=await tx.$queryRawUnsafe('SELECT * FROM "AccountDeletionLifecycle" WHERE "userId"=$1',id);
  if(!(rows[0].deleteAfter instanceof Date)||+rows[0].deleteAfter-+rows[0].requestedAt!==30*86400000)throw Error('Deadline storage mismatch');
  const early:any[]=await tx.$queryRawUnsafe('UPDATE "AccountDeletionLifecycle" SET status=\'PURGING\' WHERE "userId"=$1 AND status=\'PENDING\' AND "deleteAfter"<=now() RETURNING *',id);if(early.length)throw Error('Early claim allowed');
  await tx.$executeRawUnsafe('UPDATE "AccountDeletionLifecycle" SET "deleteAfter"=now()-interval \'1 second\' WHERE "userId"=$1',id);
  const due:any[]=await tx.$queryRawUnsafe('UPDATE "AccountDeletionLifecycle" SET status=\'PURGING\' WHERE "userId"=$1 AND status=\'PENDING\' AND "deleteAfter"<=now() RETURNING *',id);if(due.length!==1)throw Error('Due claim failed');
  const duplicate:any[]=await tx.$queryRawUnsafe('UPDATE "AccountDeletionLifecycle" SET status=\'PURGING\' WHERE "userId"=$1 AND status=\'PENDING\' AND "deleteAfter"<=now() RETURNING *',id);if(duplicate.length)throw Error('Duplicate claim allowed');
  tested=true;throw rollback;
 });}catch(e){if(e!==rollback)throw e;}
 const remain:any[]=await prisma.$queryRawUnsafe('SELECT count(*)::int AS n FROM "AccountDeletionLifecycle" WHERE "userId"=$1',id);if(!tested||remain[0].n!==0)throw Error('Fixture rollback not verified');
 console.log('PASS: real PostgreSQL deadline storage, no early claim, exactly-once due claim, fixture fully rolled back. No account, login or media data changed.');
}
main().finally(()=>prisma.$disconnect());
