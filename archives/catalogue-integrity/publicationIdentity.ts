import crypto from 'node:crypto';

export const STORY_IDENTITY_KIND = 'story-fulltext-v1';
const text = (value:unknown) => String(value||'').normalize('NFC').replace(/\s+/g,' ').trim();
export function storyIdentity(payload:any) {
  return crypto.createHash('sha256').update(JSON.stringify({
    body:text(payload?.body),
    parts:(Array.isArray(payload?.parts)?payload.parts:[]).map((part:any)=>({number:Number(part.number)||0,body:text(part.body)})),
  })).digest('hex');
}
export function comicPageIdentity(pages:unknown) {
  const values = Array.isArray(pages)?pages.map(v=>String(v||'').trim()).filter(Boolean):[];
  return values.length ? crypto.createHash('sha256').update(JSON.stringify(values)).digest('hex') : '';
}
export function sameComicIdentity(existing:any,incoming:any) {
  const pages = comicPageIdentity(incoming.pages);
  if (pages && pages === comicPageIdentity(existing.pages)) return true;
  const a=existing.canonical||existing,b=incoming.canonical||incoming;
  // A provider's hash may identify a cover rather than the complete work.
  // Do not merge different chapters on that evidence alone.
  const sourceA=String(a.sourceId||a.canonicalSourceId||''),sourceB=String(b.sourceId||b.canonicalSourceId||'');
  return Boolean(sourceA && sourceA===sourceB &&
    Number(a.partNumber||0)===Number(b.partNumber||0) &&
    String(a.collectionId||'')===String(b.collectionId||''));
}
export function distinctComicCards<T extends {pages?:string[]}>(items:T[]):T[] {
  const seen=new Set<string>();return items.filter(item=>{const key=comicPageIdentity(item.pages);if(!key)return true;if(seen.has(key))return false;seen.add(key);return true});
}
export function distinctStoryCards<T extends {body?:string;parts?:any[]}>(items:T[]):T[] {
  const seen=new Set<string>();return items.filter(item=>{const key=storyIdentity(item);if(seen.has(key))return false;seen.add(key);return true});
}
