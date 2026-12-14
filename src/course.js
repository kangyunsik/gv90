import * as T from 'three';
import {TRACK,N,sample,direction,railOffset,startPose,trackDistance} from './layout.js';

const mat=(color,roughness=.86)=>new T.MeshStandardMaterial({color,roughness});
export function buildCourse(scene,world,R){
 const root=new T.Group();root.name='GV90 technical circuit';scene.add(root);
 const grass=new T.PlaneGeometry(960,960,62,62);grass.rotateX(-Math.PI/2);const pos=grass.attributes.position, cols=[];
 for(let i=0;i<pos.count;i++){
  const x=pos.getX(i),z=pos.getZ(i);const n=.42+.18*Math.sin(x*.042+z*.074)+.20*Math.sin(x*.09-z*.024);const c=new T.Color('#536049').lerp(new T.Color('#849277'),n);
  const ds=Math.sqrt((x*.82)**2+(z*.93)**2);const hills=19*Math.exp(-((x-145)**2+(z+194)**2)/14800)+18*Math.exp(-((x+178)**2+(z+125)**2)/9600)+13*Math.exp(-((x-150)**2+(z-128)**2)/8600);
  pos.setY(i,-.023+(1-Math.exp(-(Math.max(0,ds-109)**2)/4100))*hills);cols.push(c.r,c.g,c.b);
 }
 grass.setAttribute('color',new T.Float32BufferAttribute(cols,3));grass.computeVertexNormals();const field=new T.Mesh(grass,new T.MeshStandardMaterial({vertexColors:true,roughness:.97}));field.receiveShadow=true;root.add(field);
 const ground=world.createCollider(R.ColliderDesc.cuboid(460,.30,460).setTranslation(0,-.30,0).setFriction(1));
 const asphalt=mat('#313a3f'),white=mat('#e7eddf'),dust=mat('#797e6b'),red=mat('#ae493c'),blue=mat('#466a73'),mint=mat('#9bc2b4'),dark=mat('#243336');
 const onHairpin=(p)=>p.x>=22&&p.x<64&&p.z>-43&&p.z<3;
 const onSweeper=(p)=>p.x>64&&p.z>-72&&p.z<-32;
 const onBend=(i)=>{const a=direction(i-3),b=direction(i+3);return a.dot(b)<.9982;};
 function band(left,right,y,mats,style){
  mats=Array.isArray(mats)?mats:[mats];const v=[],g=new T.BufferGeometry(),groups=mats.map(()=>[]);
  const value=(p,i)=>typeof p==='function'?p(i):p;
  for(let i=0;i<=N;i++)for(const o of [left,right]){const p=sample(i,value(o,i));v.push(p.x,y,p.z);}
  for(let i=0;i<N;i++){
   const slot=style?style(i):0;if(slot<0)continue;const q=2*i;
   groups[slot].push(q,q+1,q+2,q+1,q+3,q+2);
  }
  const idx=[];groups.forEach((items,i)=>{if(!items.length)return;g.addGroup(idx.length,items.length,i);idx.push(...items);});
  g.setAttribute('position',new T.Float32BufferAttribute(v,3));g.setIndex(idx);g.computeVertexNormals();mats.forEach(m=>m.side=T.DoubleSide);
  const ob=new T.Mesh(g,mats.length===1?mats[0]:mats);ob.receiveShadow=true;root.add(ob);return ob;
 }
 band(i=>railOffset(i,-1),i=>railOffset(i,1),.001,dust);
 band(-TRACK.road,TRACK.road,.009,asphalt);
 band(-4.6,-3.55,.010,mat('#363d42'));band(3.55,4.6,.010,mat('#363d42'));
 for(const s of [-1,1]){
  const curbPair=s<0?[-7.12,-6.23]:[6.23,7.12];
  band(...curbPair,.018,[white,red],i=>onBend(i)?Math.floor(i/2)%2:-1);
  const verge=s<0?[i=>railOffset(i,-1)+.32,-7.15]:[7.15,i=>railOffset(i,1)-.32];
  band(...verge,.011,[blue,mint],i=>onHairpin(sample(i))||onSweeper(sample(i))?Math.floor(i/2)%5===0?1:0:-1);
 }
 band(-6.03,-5.90,.022,white);band(5.90,6.03,.022,white);
 band(-.056,.056,.020,mat('#a9b9af'),i=>i%7<3?0:-1);
 function at(i,side=0){const d=direction(i),p=sample(i,side);const o=new T.Group();o.position.copy(p);o.rotation.y=Math.atan2(-d.x,-d.z);root.add(o);return o;}
 const lineI=TRACK.startIndex+4;
 const checkers=at(lineI),chips=new T.BoxGeometry(.50,.005,.48);
 for(let x=0;x<23;x++)for(let z=0;z<2;z++){
  const chip=new T.Mesh(chips,(x+z)%2?dark:white);chip.position.set((x-11)*.50,.022,(z-.5)*.48);checkers.add(chip);
 }
 function rails(side){
  const stride=3,M=N/stride;const metal=mat('#839490',.49);metal.metalness=.48;
  const beam=new T.InstancedMesh(new T.BoxGeometry(1,.40,.14),metal,M);const cover=new T.InstancedMesh(new T.BoxGeometry(1,.065,.147),white,M);const support=new T.InstancedMesh(new T.BoxGeometry(.10,.64,.13),dark,M);const dummy=new T.Object3D();
  for(let i=0;i<M;i++){
   const k=i*stride,a=sample(k,railOffset(k,side)),b=sample(k+stride,railOffset(k+stride,side)),m=a.clone().lerp(b,.5),d=b.clone().sub(a),yaw=Math.atan2(-d.z,d.x);
   dummy.position.set(m.x,.54,m.z);dummy.rotation.set(0,yaw,0);dummy.scale.set(d.length()+.055,1,1);dummy.updateMatrix();beam.setMatrixAt(i,dummy.matrix);dummy.position.y=.762;dummy.updateMatrix();cover.setMatrixAt(i,dummy.matrix);
   dummy.position.copy(a);dummy.position.y=.32;dummy.scale.setScalar(1);dummy.updateMatrix();support.setMatrixAt(i,dummy.matrix);
   const q=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),yaw);
   world.createCollider(R.ColliderDesc.cuboid(d.length()/2+.05,.52,.10).setTranslation(m.x,.51,m.z).setRotation(q).setFriction(.24).setRestitution(.16));
  }
  beam.receiveShadow=true;root.add(beam,cover,support);
 }
 rails(-1);rails(1);
 function plate(w,h,label,sub,accent='#a8efd1'){
  const c=document.createElement('canvas');c.width=1024;c.height=256;const q=c.getContext('2d');q.fillStyle='#202e2f';q.fillRect(0,0,1024,256);q.fillStyle=accent;q.fillRect(0,0,16,256);q.fillRect(16,233,1008,7);
  q.fillStyle='#e9f2e8';q.font='bold '+(sub?'81':'134')+'px system-ui,sans-serif';q.textAlign='center';q.textBaseline='middle';q.fillText(label,522,sub?106:111,950);
  if(sub){q.fillStyle=accent;q.font='600 39px system-ui,sans-serif';q.fillText(sub,522,178,920);}
  const tx=new T.CanvasTexture(c);tx.colorSpace=T.SRGBColorSpace;tx.anisotropy=4;
  const m=new T.MeshBasicMaterial({map:tx,side:T.FrontSide});return new T.Mesh(new T.PlaneGeometry(w,h),m);
 }
 const gateway=at(lineI);
 const postGeo=new T.BoxGeometry(.28,5.6,.35),crossGeo=new T.BoxGeometry(26.1,.26,.3);
 for(const x of [-12.88,12.88]){const support=new T.Mesh(postGeo,dark);support.position.set(x,2.78,0);gateway.add(support);}
 const beam=new T.Mesh(crossGeo,dark);beam.position.y=5.48;gateway.add(beam);
 const panel=plate(8.2,1.13,'GV90  /  TECHNICAL CIRCUIT','01    /    TEST SESSION');panel.position.set(0,4.9,.19);gateway.add(panel);
 const signs=[{x:-68,z:-59,label:['75','35'],s:-1},{x:72,z:-51,label:['75','35'],s:1},{x:26,z:-25,label:['75','35'],s:1}];
 for(const m of signs){
  const nearest=trackDistance(m.x,m.z).index;
  m.label.forEach((l,k)=>{const i=nearest-(k?24:49),a=at(i,m.s*(TRACK.road+1.45));const p=plate(1.09,.68,l,'m','#f3dc9c');p.position.set(0,1.08,0);a.add(p);const leg=new T.Mesh(new T.BoxGeometry(.055,.82,.055),dark);leg.position.y=.41;a.add(leg);});
 }
 return {root,ground,start:startPose()};
}
