// Resolve only links observed on source pages. No generated chapter URLs.
export function numberedStoryTitle(title, body = '') {
  const text = String(title || '').trim();
  const marker = /\b(?:chapters?|chs?|parts?|pts?)\.?[\s:#_-]*(\d{1,6}|[ivxlcdm]{1,8}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)(?:\s*[-–—]\s*(\d{1,6}|[ivxlcdm]{1,8}))?(?:\s+of\s+(\d{1,6}))?\b/i.exec(text);
  if (!marker) return {numbered:false,baseTitle:text,start:0,end:0,total:0,final:false};
  const number=value=>{if(/^\d+$/.test(value))return Number(value);const words='one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');const word=words.indexOf(value.toLowerCase());if(word>=0)return word+1;const v={I:1,V:5,X:10,L:50,C:100,D:500,M:1000};const s=value.toUpperCase();let n=0;for(let i=0;i<s.length;i++)n+=v[s[i]]<(v[s[i+1]]||0)?-v[s[i]]:v[s[i]];return n;};
  const start=number(marker[1]),end=marker[2]?number(marker[2]):start;
  const before=text.slice(0,marker.index).replace(/[\s:–—-]+$/g,'').trim();
  const after=text.slice(marker.index+marker[0].length).replace(/^[\s:–—-]+/g,'').trim();
  const totalEvidence=String(body).slice(0,12000).match(/\bpart\s+(\d+)\s+of\s+(?:the\s+)?(\d+)\s+part\s+series\b/i);
  const total=Number(marker[3] || (Number(totalEvidence?.[1])===start ? totalEvidence?.[2] : 0) || 0);
  return {numbered:start>0,baseTitle:before||after||text,start,end:Math.max(start,end),total,
    final:/^(?:(?:the\s+)?final(?:e)?(?:\s+(?:part|chapter))?|the\s+end)[.!]?$/i.test(after) || /\b(?:final|last)\s+(?:part|chapter)\b/i.test(marker.index>0?text.slice(Math.max(0,marker.index-7),marker.index+marker[0].length):'')};
}

const key = value => String(value||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
export const sameStoryWork = (a,b) => key(a) === key(b);
const host = url => new URL(url).hostname.toLowerCase().replace(/^www\./,'');
const identity = url => {const u=new URL(url);return host(url)+(host(url)==='sexstories.com' ? u.pathname.match(/^\/story\/\d+/)?.[0]||u.pathname.replace(/\/+$/,'') : u.pathname.replace(/\/+$/,''));};
export function observedStoryLinks(html, base, textOf) {
  const links=[];
  for(const m of String(html).matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi))try{
    const url=new URL(m[1].replace(/&amp;/gi,'&'),base);
    if(!['http:','https:'].includes(url.protocol)||host(url.href)!==host(base)||url.username||url.password||url.port!==new URL(base).port)continue;
    url.hash='';links.push({url:url.href,label:textOf(m[2]).trim()});
  }catch{}
  return links;
}
function authorLinks(html, base, textOf) {
  // The source's byline is above CONTENT. Profile links below it include
  // voters/commenters and must never be used as author evidence.
  const scope=host(base)==='sexstories.com'
    ? String(html).split(/id\s*=\s*["']story_center_panel["']/i)[1]?.split(/<!--\s*CONTENT\s*-->/i)[0] || ''
    : String(html);
  return observedStoryLinks(scope,base,textOf).filter(l=>
    host(base)==='sexstories.com' ? /^\/profile\d+(?:\/[^/]*)?\/?$/.test(new URL(l.url).pathname)
    : /^\/authors\/[^/]+\/works\/stories\/?$/.test(new URL(l.url).pathname)).slice(0,1);
}
export function storyAuthorIdentity(html,base,textOf) {
  const author=authorLinks(html,base,textOf)[0];
  if(!author)return '';
  const u=new URL(author.url);
  return host(base)+(u.pathname.match(/^\/profile\d+/)?.[0]||u.pathname.replace(/\/+$/,''));
}

export async function resolveObservedStorySeries({html,sourceUrl,descriptor,loadHtml,textOf,describe=numberedStoryTitle}) {
  if(!descriptor.numbered)return {urls:[sourceUrl],evidence:{mode:'standalone'}};
  const evidence={mode:'observed_links',indexPages:[],parts:[],expectedParts:descriptor.total||null,endProven:false};
  const fail=(reason)=>{const e=new Error(reason);e.seriesEvidence=evidence;throw e;};
  const workKey=key(descriptor.baseTitle);
  const candidates=new Map([[identity(sourceUrl),{url:sourceUrl,descriptor}]]);
  const add=(links,formal=false)=>{
    for(const l of links){
      if(!/^\/(?:s\/[^/]+|story\/\d+(?:\/[^/]*)?)\/?$/.test(new URL(l.url).pathname))continue;
      const d=describe(l.label);
      if(!d.numbered || (!formal && key(d.baseTitle)!==workKey))continue;
      const id=identity(l.url);
      const previous=candidates.get(id);
      if(!previous)candidates.set(id,{url:l.url,descriptor:d});
      else {
        const before=previous.descriptor;
        if(before.start!==d.start||before.end!==d.end||(before.total&&d.total&&before.total!==d.total))fail('STORY_SERIES_INCOMPLETE_CONFLICTING_TOTALS');
        previous.descriptor={...before,total:before.total||d.total,final:before.final||d.final};
      }
    }
  };
  const initial=observedStoryLinks(html,sourceUrl,textOf);
  add(initial);
  const indexes=initial.filter(l=>/^\/series\//.test(new URL(l.url).pathname)).slice(0,2);
  const authors=authorLinks(html,sourceUrl,textOf);
  evidence.author=storyAuthorIdentity(html,sourceUrl,textOf);
  evidence.formalIndex=false;
  const queue=[...indexes.map(l=>({...l,formal:true})),...authors.map(l=>({...l,formal:false,authorRoot:new URL(l.url).pathname.replace(/\/+$/,'')}))];
  const visited=new Set();let pending=false;
  while(queue.length && visited.size<6){
    const page=queue.shift();if(visited.has(page.url))continue;visited.add(page.url);
    const pageHtml=await loadHtml(page.url);evidence.indexPages.push(page.url);
    const links=observedStoryLinks(pageHtml,page.url,textOf);
    // A recommended series link is not this story's series. Membership of the
    // original story must be visible on a formal index before trusting it.
    const seedMember=links.some(l=>identity(l.url)===identity(sourceUrl));
    if(page.formal && !seedMember)continue;
    if(page.formal)evidence.formalIndex=true;
    add(links,page.formal);
    for(const link of links){
      const u=new URL(link.url),root=page.authorRoot||new URL(page.url).pathname.replace(/\/+$/,'');
      const tail=u.pathname.slice(root.length);
      const pagination=u.pathname.startsWith(root) && (/^\/(?:page\/)?\d+\/?$/.test(tail) || (!tail && /^(?:\?|&)(?:page|p)=\d+(?:&|$)/.test(u.search)));
      if(pagination&&!visited.has(link.url)&&!queue.some(p=>p.url===link.url))queue.push({...page,url:link.url});
    }
  }
  pending=queue.some(p=>!visited.has(p.url));
  const parts=[...candidates.values()].sort((a,b)=>a.descriptor.start-b.descriptor.start);
  evidence.parts=parts.map(p=>({number:p.descriptor.start,end:p.descriptor.end,url:p.url}));
  const totals=[...new Set(parts.map(p=>p.descriptor.total).filter(Boolean))];
  const finals=parts.filter(p=>p.descriptor.final).map(p=>p.descriptor.end);
  if(totals.length>1 || new Set(finals).size>1 || (totals.length&&finals.length&&totals[0]!==finals[0]))fail('STORY_SERIES_INCOMPLETE_CONFLICTING_TOTALS');
  const expected=totals[0]||finals[0]||0;evidence.expectedParts=expected||null;
  let next=1;
  for(const part of parts){
    if(part.descriptor.start!==next)fail(`STORY_SERIES_GAP_AT_${next}`);
    next=part.descriptor.end+1;
  }
  if(expected&&next-1!==expected)fail(`STORY_SERIES_INCOMPLETE_${next-1}_OF_${expected}`);
  if(pending)fail('STORY_SERIES_INCOMPLETE_INDEX_PAGE_LIMIT');
  if(!expected)fail('STORY_SERIES_END_UNPROVEN');
  if(parts.length>80)fail('STORY_SERIES_INCOMPLETE_PART_LIMIT');
  if(parts.length>1&&!evidence.formalIndex&&!evidence.author)fail('STORY_SERIES_INCOMPLETE_AUTHOR_UNPROVEN');
  evidence.endProven=true;
  return {urls:parts.map(p=>p.url),evidence};
}
