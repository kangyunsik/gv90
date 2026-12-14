import * as T from 'three';
import {createPhysics} from '../core/physics.js';
import {placeModel} from '../core/assets.js';
import {t,onLanguage} from '../core/text.js';
import {buildCourse} from './course.js';
import {TRACK,trackDistance,mapPath,mapPoint} from './layout.js';
import {createDriveAudio} from './drive-audio.js';
import {CENTRE_Y,createVehicle} from './vehicle.js';
import './hud.css';

const STEP=1/60, labels=['FL','FR','RL','RR'];
const smooth=(d,h)=>1-Math.exp(-d*h);
const timeString=(n)=>`${String(Math.floor(n/60)).padStart(2,'0')}:${(n%60).toFixed(1).padStart(4,'0')}`;
export function createGame({scene,camera,lighting,input,flow,tuning,audio,ui,state}){
 lighting.setTime(15.7);lighting.setGrade('natural');lighting.setWeather({clouds:.16});
 const phy=createPhysics(); const world=phy.world;world.timestep=STEP;
 const course=buildCourse(scene,world,phy.RAPIER), car=createVehicle(world,phy.RAPIER,course.start,course.ground);
 const shell=new T.Group();shell.name='GV90 physics body';scene.add(shell);
 const visual=new T.Group();visual.position.y=-CENTRE_Y;shell.add(visual);
 let asset,camAnchor,steerwheel,pivots=[],rolls=[],lastSusp=[],display,driveAudio;
 const soundFrame={speed:0,load:0,slip:0,rough:0,interior:false,running:false};
 function unlinkDisplay(){if(display){display.material.dispose();display.tex.dispose();display=null;}}
 function makeDisplay(mesh){
  const im=mesh?.material?.map?.image;if(!im?.width)return;
  const canvas=document.createElement('canvas');canvas.width=im.width;canvas.height=im.height;const ctx=canvas.getContext('2d');ctx.drawImage(im,0,0);
  const tex=new T.CanvasTexture(canvas);tex.flipY=false;tex.colorSpace=T.SRGBColorSpace;
  const material=mesh.material.clone();material.map=tex;material.emissiveMap=tex;material.emissive.setRGB(.60,.60,.60);mesh.material=material;display={ctx,tex,material,value:-1};
 }
 function drawDisplay(n){
  if(!display||display.value===n)return;display.value=n;const {ctx,tex}=display;
  ctx.fillStyle='#0d181c';ctx.fillRect(111,154,167,92);ctx.fillStyle='#f0f7f6';ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='700 76px Arial,sans-serif';ctx.fillText(String(n),194,204);tex.needsUpdate=true;
 }
 let view=state?.view==='cockpit'?'cockpit':'chase', jump=true, resetToast=0, accum=0, off=false;
 const p=placeModel('models/gv90-racing.glb',visual,{onReplace:bind});
 function bind({model}){
  if(!model?.getObjectByName('Driver_Camera'))return;
  asset=model;asset.position.set(0,0,0);asset.rotation.set(0,0,0);asset.scale.setScalar(1);
  camAnchor=asset.getObjectByName('Driver_Camera');steerwheel=asset.getObjectByName('SteeringWheel_Spin');unlinkDisplay();
  asset.traverse(o=>{if(o.isMesh&&o.material?.name==='Infotainment | static display')makeDisplay(o);});
  pivots=labels.map((label,i)=>asset.getObjectByName((i<2?'Steer_':'Hub_')+label));
  rolls=labels.map(label=>asset.getObjectByName(`Wheel_${label}_Spin`));lastSusp=labels.map(()=>.43);
  asset.traverse(o=>{if(o.isMesh){o.castShadow=!o.name.startsWith('Glazing');o.receiveShadow=false;}});jump=true;
 }
 p.ready.then(bind);
 input.bind({camera:['KeyC','PadX'],reset:['KeyR','PadY'],action:['Space','PadB']});
 const hud=document.createElement('div');hud.className='circuit-hud';hud.innerHTML=`
 <div class="r-brand"><div class="r-slug"><b></b><span data-copy="game.tag"></span></div><strong data-copy="game.title"></strong><small data-copy="game.subtitle"></small></div>
 <div class="r-top"><button class="r-button hit r-camb" data-copy="game.cam_button"></button><button class="r-button hit r-reset" data-copy="game.reset_button"></button></div>
 <div class="r-status"><b></b><span></span></div>
 <div class="r-dials"><div class="r-view" data-view></div><div class="r-digital"><span class="r-gear">N</span><output>000</output><small data-copy="game.speed"></small></div><div class="r-bar"><b></b></div></div>
 <div class="r-map"><svg viewBox="0 0 86 112" role="presentation"><path d="${mapPath}" class="r-mapedge"/><path d="${mapPath}" class="r-maproad"/><circle cx="12" cy="56" r="4.3" class="r-mapdot"/></svg><div><span data-copy="game.lap"></span><strong>00:00.0</strong></div></div>
 <div class="r-keys" data-copy="game.keys"></div>
 <div class="r-paused" hidden><strong data-copy="game.pause"></strong><button class="r-button hit" data-copy="game.resume"></button></div>`;
 ui.append(hud);
 const q=(s)=>hud.querySelector(s),speed=q('output'),gear=q('.r-gear'),status=q('.r-status'),statusText=q('.r-status span'),bar=q('.r-bar b'),viewLabel=q('[data-view]'),clock=q('.r-map strong'),dot=q('.r-mapdot'),paused=q('.r-paused');
 function lang(){
  hud.querySelectorAll('[data-copy]').forEach(el=>el.textContent=t(el.dataset.copy));
  input.touch({move:true,look:false,buttons:[{action:'touch_go',label:t('game.accel')},{action:'touch_down',label:t('game.reverse')},{action:'action',label:t('game.brake')}]});
 }
 const unLang=onLanguage(lang);lang();
 function swap(){view=view==='chase'?'cockpit':'chase';jump=true;}
 function reset(){car.reset();jump=true;resetToast=1.25;}
 q('.r-camb').onclick=swap;q('.r-reset').onclick=reset;q('.r-paused button').onclick=()=>flow.resume();
 const unReset=flow.on('restart',reset);const unFlow=flow.on('change',({to})=>{paused.hidden=to!=='paused';if(to!=='playing'&&driveAudio){soundFrame.running=false;driveAudio.update(soundFrame);}});flow.start();
 // Camera and chassis all use the authored GLB convention: Y up, -Z forward.
 const look=new T.Vector3(), target=new T.Vector3(), fwd=new T.Vector3(), camPos=new T.Vector3(), camQ=new T.Quaternion(), camGoal=new T.Quaternion(), aim=new T.Object3D();
 const bodyPos=new T.Vector3(), refQ=new T.Quaternion();
 function draw(d){
  const pos=car.body.translation(),rot=car.body.rotation();bodyPos.set(pos.x,pos.y,pos.z);refQ.set(rot.x,rot.y,rot.z,rot.w);
  shell.position.copy(bodyPos);shell.quaternion.copy(refQ);
  for(let i=0;i<pivots.length;i++){
   if(!pivots[i]||!rolls[i])continue;
   const len=car.wheels.wheelSuspensionLength(i)??.24;
   const y=T.MathUtils.clamp(CENTRE_Y+.03-len,.32,.53);lastSusp[i]=jump?y:T.MathUtils.lerp(lastSusp[i],y,smooth(23,d));
   pivots[i].position.y=lastSusp[i];if(i<2)pivots[i].rotation.y=car.steer;rolls[i].rotation.x=-(car.wheels.wheelRotation(i)||0);
  }
  if(steerwheel)steerwheel.rotation.z=car.steer*8.3;
  shell.updateMatrixWorld(true);
  let fov;
  if(view==='cockpit'&&camAnchor){
   camAnchor.getWorldPosition(camPos);camAnchor.getWorldQuaternion(camQ);camera.position.copy(camPos);camera.quaternion.copy(camQ);fov=Math.max(camAnchor.fov??68,Math.min(91,2*T.MathUtils.radToDeg(Math.atan(.595/camera.aspect))));camera.near=.03;
  }else{
   fwd.set(0,0,-1).applyQuaternion(refQ);fwd.y=0;fwd.normalize();
   target.copy(bodyPos).addScaledVector(fwd,-(7.6+car.speed*.014));target.y+=3.52;
   look.copy(bodyPos).addScaledVector(fwd,3.8);look.y+=.75;
   if(jump)camera.position.copy(target);else camera.position.lerp(target,smooth(6.3,d));aim.position.copy(camera.position);aim.lookAt(look);camera.lookAt(look);fov=57+Math.min(7,car.speed*.056);camera.near=.11;
  }
  camera.fov=fov;camera.updateProjectionMatrix();jump=false;
  const phrase=resetToast>0?'game.resetdone':car.impact>0?'game.barrier':off?'game.runoff':'game.surface';status.dataset.kind=phrase;statusText.textContent=t(phrase);
  if(view==='cockpit')drawDisplay(Math.round(car.speed));speed.textContent=String(Math.round(car.speed)).padStart(3,'0');gear.textContent=t('game.gear_'+car.gear);viewLabel.textContent=t(view==='chase'?'game.chase':'game.cockpit');
  bar.style.transform=`scaleX(${Math.min(1,car.speed/145)})`;clock.textContent=timeString(car.time);
  const [mx,my]=mapPoint(bodyPos.x,bodyPos.z);dot.setAttribute('cx',mx);dot.setAttribute('cy',my);
 }
 draw(.016);
 return {
  update(d){
   if(input.pressed('camera'))swap();if(input.pressed('reset'))reset();
   const cmd={steer:input.axis('left','right'),go:Math.max(input.down('up')?1:0,input.down('touch_go')?1:0),back:Math.max(input.down('down')?1:0,input.down('touch_down')?1:0),hard:input.down('action')};
   const tune={thrust:tuning.get('thrust')??2250,grip:tuning.get('grip')??1.65,spring:tuning.get('spring')??32,steer:tuning.get('steer')??24,fastSteer:tuning.get('fastSteer')??.57,speed:tuning.get('speed')??139};
   accum=Math.min(accum+d,6*STEP);while(accum+1e-8>=STEP){const now=car.body.translation();off=trackDistance(now.x,now.z).distance>TRACK.road;
    car.step(STEP,cmd,tune,off);accum-=STEP;if(now.y<-.55||now.y>9){reset();break;}
   }
   resetToast=Math.max(0,resetToast-d);draw(d);
   if(!driveAudio&&audio.context.state==='running')driveAudio=createDriveAudio(audio.context,audio.bus('sfx'));
   if(driveAudio){soundFrame.speed=car.speed;soundFrame.load=cmd.hard?0:Math.max(cmd.go,cmd.back*(car.gear==='r'?.63:0));soundFrame.slip=car.slip;soundFrame.rough=off?1:0;soundFrame.interior=view==='cockpit';soundFrame.running=flow.state==='playing';driveAudio.update(soundFrame);}
  },
  save(){const p=car.body.translation();return {view,speed:Math.round(car.speed),pos:[p.x,p.y,p.z],off,steer:car.steer,grounded:[0,1,2,3].filter(i=>car.wheels.wheelIsInContact(i)).length,model:!!asset,hits:car.hits,gear:car.gear,cockpitGauge:display?.value??-1,audio:driveAudio?.read()??null,slip:car.slip};},
  dispose(){unLang?.();unReset();unFlow();driveAudio?.dispose();unlinkDisplay();p.remove();world.free();hud.remove();},
  picture(on){hud.hidden=on;}
 };
}
