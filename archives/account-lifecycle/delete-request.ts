import { NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { assertTrustedMutationRequest } from '@/lib/requestSecurity';
import { scheduleAccountDeletion } from '@/lib/accountDeletionLifecycle';
export const runtime='nodejs';
export async function POST(req:NextRequest){
 try{assertTrustedMutationRequest(req);}catch{return NextResponse.json({ok:false,error:'UNTRUSTED_ORIGIN'},{status:403});}
 const session=await getSession();if(!session?.userId)return NextResponse.json({ok:false,error:'UNAUTH'},{status:401});
 const body=await req.json().catch(()=>null);
 if(body?.confirmDeletion!==true||body?.recoveryDays!==30)return NextResponse.json({ok:false,error:'Confirm the 30-day deletion notice first.'},{status:400});
 try{
  const row=await scheduleAccountDeletion(session.userId);
  if(row.status!=='PENDING')return NextResponse.json({ok:false,error:row.status==='REACTIVATED'?'A verified sign-in cancelled this deletion. Your account remains active.':'This account already has a deletion in progress.'},{status:409,headers:{'Cache-Control':'no-store'}});
  const response=NextResponse.json({ok:true,status:row.status,deleteAfter:row.deleteAfter,message:'Your account is deactivated. Sign in with this email within 30 days to restore it. Otherwise permanent deletion runs automatically after the recovery period.'},{headers:{'Cache-Control':'no-store'}});
  for(const name of ['session','sv_session','__Host-session','__Host-sv_session','__Secure-session','__Secure-sv_session','sid','token']){
   const cookie=`${name}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
   response.headers.append('Set-Cookie',cookie);
   if(!name.startsWith('__Host-'))response.headers.append('Set-Cookie',cookie+'; Domain=.sirensvoid.com');
  }
  return response;
 }catch(e:any){const staff=e?.message==='STAFF_ACCOUNT_CONTACT_SUPPORT';return NextResponse.json({ok:false,error:staff?'Staff accounts require an owner review before deletion.':'Could not confirm scheduling. If you were signed out, the account may already be deactivated. A verified sign-in during the 30-day window restores it.'},{status:staff?403:503});}
}
