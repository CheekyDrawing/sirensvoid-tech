import {prisma} from '@/lib/prisma';
import {STORY_IDENTITY_KIND,storyIdentity} from '@/lib/publicationIdentity';

// Backfilled before activation. The ledger and Post insert commit atomically.
export async function createUniqueStory(data:any,include:any) {
  const key=storyIdentity(JSON.parse(String(data.content)));
  return prisma.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(810211, 1)`;
    const matches=await tx.$queryRaw<Array<{record_id:string}>>`SELECT record_id FROM sv_publication_identity WHERE kind=${STORY_IDENTITY_KIND} AND key=${key}`;
    if(matches.length){
      const existing=await tx.post.findUnique({where:{id:matches[0].record_id},include});
      if(!existing || existing.state!=='ACTIVE' || existing.visibility!=='STORY') throw new Error('STORY_PREVIOUSLY_REMOVED_OR_HELD');
      if(storyIdentity(JSON.parse(String(existing.content)))!==key) throw new Error('STORY_IDENTITY_RETIRED');
      return {item:existing,deduplicated:true};
    }
    const item=await tx.post.create({data,include});
    await tx.$executeRaw`INSERT INTO sv_publication_identity(kind,key,record_id) VALUES (${STORY_IDENTITY_KIND},${key},${item.id})`;
    return {item,deduplicated:false};
  },{maxWait:10_000,timeout:20_000});
}
