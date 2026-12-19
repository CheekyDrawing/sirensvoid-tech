const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),{createRequire}=require('node:module');
const ts=require('typescript');let count=0;
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
function check(label,fn){fn();count++;console.log('PASS '+label)}
function compile(source,name='fixture.tsx'){const r=ts.transpileModule(source,{fileName:name,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});assert.equal((r.diagnostics||[]).filter(x=>x.category===ts.DiagnosticCategory.Error).length,0);return r.outputText;}
function load(source,requireFn,extra={}){const exports={};vm.runInNewContext(compile(source),{exports,require:requireFn,URL,Set,...extra});return exports;}
const helper=load(read('linkedMediaPreview.ts'),()=>{throw Error('No dependency expected')});
for(const raw of ['javascript:alert(1)','data:text/html,hi','//outside.test/item','file:///test','https://user:pass@example.test/x','/\\outside.test'])check('unsafe preview URL rejected '+raw.split(':')[0],()=>assert.equal(helper.safePreviewUrl(raw),''));
check('normal local and HTTPS paths accepted',()=>{assert.equal(helper.safePreviewUrl('/api/media/file?id=fixture'),'/api/media/file?id=fixture');assert.equal(helper.safePreviewUrl('https://example.test/image.jpg'),'https://example.test/image.jpg')});
check('JPEG preview uses actual returned image',()=>{const d=helper.linkedMediaPreview({url:'/fixture.jpg',mime:'image/jpeg'});assert.equal(d.kind,'image');assert.equal(d.src,'/fixture.jpg')});
check('video identified by MIME on extensionless URLs',()=>assert.equal(helper.linkedMediaPreview({url:'/api/media/file?id=f',contentType:'video/mp4'}).kind,'video'));
check('video identified by extension with query',()=>assert.equal(helper.linkedMediaPreview({url:'https://example.test/x.mp4?token=fixture'}).kind,'video'));
check('direct MP4 preferred to HLS source',()=>{const d=helper.linkedMediaPreview({playbackUrl:'/stream.m3u8',url:'/video.mp4',posterUrl:'/poster.jpg'});assert.equal(d.src,'/video.mp4');assert.equal(d.hlsSrc,'/stream.m3u8');assert.equal(d.poster,'/poster.jpg')});
check('media-ID-only references supported',()=>{const d=helper.linkedMediaPreview({mediaId:'a b',mime:'video/mp4'});assert.equal(d.src,'/api/media/file?id=a%20b');assert.equal(d.kind,'video')});
check('alternate server reference fields supported',()=>{assert.equal(helper.linkedMediaPreview({mediaUrl:'/photo.webp',thumbnailUrl:'/thumb.jpg'}).src,'/photo.webp');assert.equal(helper.linkedMediaPreview({publicUrl:'/photo.webp'}).src,'/photo.webp');assert.equal(helper.linkedMediaPreview({signedUrl:'/photo.webp'}).src,'/photo.webp')});
check('missing source stays empty without inventing thumbnails',()=>assert.equal(helper.linkedMediaPreview({posterUrl:'/poster.jpg'}).src,''));
check('audio references get audio controls',()=>assert.equal(helper.linkedMediaPreview({url:'/clip.mp3'}).kind,'audio'));
const jsx=(type,props)=>({type,props:props||{}}),runtime={jsx,jsxs:jsx};
function nodes(tree){const out=[];function walk(node){if(!node||typeof node!=='object')return;out.push(node);for(const child of [node.props?.children].flat(Infinity))walk(child)}walk(tree);return out;}
function harness(){const states=[];let cursor=0;const c=load(read('LinkedMediaPreview.tsx')+'\nexport { PreviewItem };',name=>{
 if(name==='react')return{useState(value){const index=cursor++;if(!(index in states))states[index]=value;return[states[index],next=>states[index]=typeof next==='function'?next(states[index]):next]}};
 if(name==='react/jsx-runtime')return runtime;
 if(name==='./HlsVideo')return{__esModule:true,default:'HlsVideo'};
 if(name==='./linkedMediaPreview')return helper;
 throw Error(name);
},{fetch(){throw Error('No requests or publication allowed')}});
 return{render(props){cursor=0;return c.PreviewItem(props)},component:c.default};}
check('empty collection renders nothing',()=>assert.equal(harness().component({items:[],onRemove(){},onClear(){}}),null));
check('every imported item is previewed, not first six only',()=>{const tree=harness().component({items:Array.from({length:12},(_,id)=>({id,url:'/fixture.jpg'})),onRemove(){},onClear(){}});assert.equal(nodes(tree).filter(n=>typeof n.type==='function').length,12)});
check('removal callback targets original media index',()=>{let removed=-1;const tree=harness().component({items:[{id:'a'},{id:'b'}],onRemove:i=>removed=i,onClear(){}});nodes(tree).filter(n=>typeof n.type==='function')[1].props.onRemove();assert.equal(removed,1)});
check('clear all callback belongs to draft only',()=>{let cleared=false;const tree=harness().component({items:[{}],onRemove(){},onClear:()=>cleared=true});nodes(tree).find(n=>n.type==='button').props.onClick();assert(cleared)});
check('image is actual source, contained and opens full-size',()=>{const tree=harness().render({item:{url:'/fixture.jpg'},index:0,disabled:false,onRemove(){}});assert.equal(nodes(tree).find(n=>n.type==='img').props.src,'/fixture.jpg');assert(nodes(tree).some(n=>n.type==='a'&&n.props.href==='/fixture.jpg'));assert(read('LinkedMediaPreview.tsx').includes('object-fit:contain'))});
check('video has controls without autoplay or whole-file preload',()=>{const tree=harness().render({item:{url:'/fixture.mp4'},index:0,disabled:false,onRemove(){}});const video=nodes(tree).find(n=>n.type==='video');assert(video.props.controls);assert(video.props.playsInline);assert.equal(video.props.preload,'metadata');assert(!video.props.autoPlay)});
check('streaming preview loads only after explicit request',()=>{const h=harness(),props={item:{url:'/fixture.m3u8'},index:0,disabled:false,onRemove(){}};let tree=h.render(props);assert(!nodes(tree).some(n=>n.type==='HlsVideo'));nodes(tree).find(n=>n.type==='button'&&n.props.children==='Load video preview').props.onClick();tree=h.render(props);assert(nodes(tree).some(n=>n.type==='HlsVideo'&&n.props.autoPause===false))});
check('media failure offers visible retry and keeps removal',()=>{const h=harness(),props={item:{url:'/fixture.jpg'},index:0,disabled:false,onRemove(){}};let tree=h.render(props);nodes(tree).find(n=>n.type==='img').props.onError();tree=h.render(props);assert(nodes(tree).some(n=>n.props.children==='Preview unavailable'));nodes(tree).find(n=>n.type==='button'&&n.props.children==='Retry preview').props.onClick();tree=h.render(props);assert(nodes(tree).some(n=>n.type==='img'))});
check('busy publishing locks remove and clear',()=>{const h=harness();const tree=h.render({item:{url:'/fixture.jpg'},index:0,disabled:true,onRemove(){}});assert(nodes(tree).find(n=>n.type==='button').props.disabled);const all=h.component({items:[{}],disabled:true,onRemove(){},onClear(){}});assert(nodes(all).find(n=>n.type==='button').props.disabled)});
check('new preview has no POST/fetch/import/publish side effect',()=>assert(!/fetch\(|post\(|uploadMedia|\.play\(/.test(read('LinkedMediaPreview.tsx'))));
for(const file of ['linkedMediaPreview.ts','LinkedMediaPreview.tsx','HlsVideo.tsx'])check('TypeScript syntax '+file,()=>compile(read(file),file));
console.log(JSON.stringify({checks:count,pass:true,liveWrites:0}));
