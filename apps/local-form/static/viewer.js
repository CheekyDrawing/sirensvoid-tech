import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
const el=document.querySelector('#viewer');
try {
const renderer=new THREE.WebGLRenderer({antialias:true,alpha:true});
renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1;
renderer.setPixelRatio(Math.min(devicePixelRatio,2));el.appendChild(renderer.domElement);
const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(40,1,.001,1000);
const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;
const sky=new THREE.HemisphereLight(0xffffff,0x667080,1.4);sky.position.set(0,0,1);scene.add(sky);
scene.add(new THREE.AmbientLight(0xffffff,.35));
for(const [p,power] of [[[2,3,4],2],[[-3,-1,2],1.2]]){const l=new THREE.DirectionalLight(0xffffff,power);l.position.set(...p);scene.add(l)}
let model,mode='clay',serial=0,frontSign=1;
function fit(){if(!model)return;const box=new THREE.Box3().setFromObject(model);const center=box.getCenter(new THREE.Vector3()),size=box.getSize(new THREE.Vector3()).length();controls.target.copy(center);camera.up.set(0,0,1);camera.position.copy(center).add(new THREE.Vector3(size*.65,size*1.8*frontSign,size*.65));camera.near=size/1000;camera.far=size*100;camera.updateProjectionMatrix();controls.update()}
function material(){model?.traverse(o=>{if(o.isMesh){if(!o.userData.original)o.userData.original=o.material; if(o.material!==o.userData.original)o.material.dispose();o.material=mode==='color'?o.userData.original:new THREE.MeshStandardMaterial({color:0xbcc6d2,roughness:.85,metalness:0,wireframe:mode==='wire',side:THREE.DoubleSide})}})}
function dispose(root){root.traverse(o=>{if(o.isMesh){o.geometry.dispose();if(o.material!==o.userData.original)o.material.dispose();const ms=Array.isArray(o.userData.original)?o.userData.original:[o.userData.original||o.material];ms.forEach(m=>{Object.values(m).forEach(v=>{if(v?.isTexture)v.dispose()});m.dispose()})}})}
window.loadModel=async function(url,metadata={}){frontSign=metadata.engine==='TripoSG'?-1:1;const request=++serial;const gltf=await new GLTFLoader().loadAsync(url);if(request!==serial){dispose(gltf.scene);return}if(model){scene.remove(model);dispose(model)}model=gltf.scene;let hasColour=false;model.traverse(o=>{if(o.isMesh){if(!o.geometry.attributes.normal)o.geometry.computeVertexNormals();const materials=Array.isArray(o.material)?o.material:[o.material];hasColour ||= !!o.geometry.attributes.color||materials.some(m=>!!m.map);for(const m of materials){if(!m.metalnessMap){m.metalness=0;m.roughness=.85}}}});document.getElementById('color').disabled=!hasColour;document.getElementById('color').title=hasColour?'Show generated vertex colours':'This model has no generated colour texture';const note=document.getElementById('materialNote');note.hidden=hasColour;note.textContent='Geometry only · This model has no generated colour texture. Clay shows its actual surface.';if(!hasColour&&mode==='color'){mode='clay';document.querySelectorAll('.modes button').forEach(b=>b.classList.toggle('active',b.id==='clay'))}scene.add(model);material();fit();document.querySelector('#empty').hidden=true};
window.clearModel=function(){serial++;if(model){scene.remove(model);dispose(model);model=null}document.querySelector('#empty').hidden=false};
window.setViewerStatus=function(title,detail){const empty=document.querySelector('#empty');empty.hidden=false;empty.querySelector('h3').textContent=title;empty.querySelector('p').textContent=detail};
for(const id of ['clay','color','wire'])document.getElementById(id).onclick=()=>{mode=id;document.querySelectorAll('.modes button').forEach(b=>b.classList.toggle('active',b.id===id));material()};
document.getElementById('reset').onclick=fit;
new ResizeObserver(()=>{const w=el.clientWidth,h=el.clientHeight;renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix()}).observe(el);
function loop(){requestAnimationFrame(loop);controls.update();renderer.render(scene,camera)}loop();
} catch(error){document.querySelector('#empty').innerHTML='<h3>3D preview could not start.</h3><p>Enable WebGL in your browser. Downloads remain available.</p>';console.error(error)}
