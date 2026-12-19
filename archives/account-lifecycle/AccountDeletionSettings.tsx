'use client';
import { useRef, useState } from 'react';
export default function AccountDeletionSettings(){
 const dialog=useRef<HTMLDialogElement>(null),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
 async function confirm(){
  if(busy)return;setBusy(true);setStatus('Deactivating your account…');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
  try{
   const response=await fetch('/api/privacy/delete-request',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmDeletion:true,recoveryDays:30}),signal:controller.signal});
   const data=await response.json();if(!response.ok||!data.ok)throw Error(data.error||'Could not confirm deletion scheduling.');
   if(data.status!=='PENDING'||typeof data.deleteAfter!=='string')throw Error('The deletion update is still loading. Refresh this page and try again.');
   window.location.replace('/auth/login?deletion=scheduled');
  }catch(e:any){setStatus(e.name==='AbortError'?'Scheduling could not be confirmed. If you were signed out, your account may be deactivated. Signing in within 30 days restores it.':e.message);setBusy(false);}finally{clearTimeout(timer);}
 }
 return <section className="rounded-2xl border border-red-500/25 bg-red-950/10 p-4" aria-label="Your account">
  <h3 className="mb-3 text-sm font-bold text-red-200">Delete your account</h3>
  <p className="mb-3 text-xs leading-relaxed text-white/70">Deactivate now. Your account is permanently deleted automatically after a 30-day recovery period.</p>
  <button type="button" onClick={()=>{setStatus('');dialog.current?.showModal();}} className="min-h-11 w-full rounded-xl border border-red-400 bg-red-700 px-4 py-3 text-sm font-bold text-white hover:bg-red-600">Delete account</button>
  <dialog ref={dialog} aria-labelledby="account-delete-title" onCancel={event=>{if(busy)event.preventDefault();}} className="m-auto w-[min(92vw,480px)] rounded-2xl border border-red-400/40 bg-[#180e19] p-6 text-white shadow-2xl backdrop:bg-black/80">
   <h2 id="account-delete-title" className="text-xl font-black">Are you sure?</h2>
   <div className="mt-4 grid gap-3 text-sm leading-relaxed text-white/80">
    <p>Your profile and posts will be hidden, and you’ll be signed out on every device.</p>
    <p><strong>Changed your mind?</strong> Sign in with the same email within 30 days to reactivate this account. You cannot create a separate account with that email during the recovery period.</p>
    <p>After 30 days, permanent deletion runs automatically. Once it finishes, you can reuse the email for a new account. Required safety or legal retention may still apply.</p>
   </div>
   {status?<p role="status" aria-live="polite" className="mt-4 text-sm text-rose-200">{status}</p>:null}
   <div className="mt-5 grid grid-cols-2 gap-3"><button type="button" autoFocus disabled={busy} onClick={()=>dialog.current?.close()} className="min-h-11 rounded-xl border border-white/25 px-4 py-3 disabled:opacity-50">Keep account</button><button type="button" disabled={busy} onClick={()=>void confirm()} className="min-h-11 rounded-xl bg-red-700 px-4 py-3 font-bold disabled:opacity-50">{busy?'Deactivating…':'Yes, delete account'}</button></div>
  </dialog>
 </section>;
}
