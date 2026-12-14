import {CatmullRomCurve3, Vector3} from 'three';

// The straight is aligned at x = -68 so that the start and braking boards follow the road edge.
const points=[[-67,56],[-68,42],[-68,7],[-68,-34],[-65,-59],[-48,-80],[-13,-88],[31,-88],[63,-80],[76,-60],[69,-45],[55,-40],[43,-40],[29,-34],[24,-21],[29,-8],[43,-2],[61,0],[76,7],[88,24],[87,43],[65,60],[34,64],[11,77],[-19,83],[-45,76],[-59,69]];
export const TRACK={road:6.2,wall:11.7,startIndex:0};
const curve=new CatmullRomCurve3(points.map(([x,z])=>new Vector3(x,0,z)),true,'centripetal');
curve.arcLengthDivisions=2200;
const count=420;
const centers=curve.getSpacedPoints(count).slice(0,count);
const cache=centers.map((p,i)=>{
 const prev=centers[(i+count-1)%count],next=centers[(i+1)%count];const heading=next.clone().sub(prev).normalize();return {p,heading,right:new Vector3(-heading.z,0,heading.x)};
});
const startZone=centers.reduce((best,p,i)=>p.distanceToSquared(new Vector3(-68,0,33))<centers[best].distanceToSquared(new Vector3(-68,0,33))?i:best,0);
TRACK.startIndex=startZone;
export const N=cache.length, circumference=curve.getLength();
const wrap=i=>((i%N)+N)%N;
export function sample(i,offset=0){const a=cache[wrap(i)];return a.p.clone().addScaledVector(a.right,offset);}
export function direction(i){return cache[wrap(i)].heading.clone();}
export function startPose(){const i=TRACK.startIndex, p=sample(i),d=direction(i);return {x:p.x,z:p.z,yaw:Math.atan2(-d.x,-d.z)};}
export function trackDistance(x,z){
 let best=Infinity,index=0,side=0,frac=0;
 for(let i=0;i<N;i++){
  const a=centers[i],b=centers[(i+1)%N],dx=b.x-a.x,dz=b.z-a.z;
  const t=Math.max(0,Math.min(1,((x-a.x)*dx+(z-a.z)*dz)/(dx*dx+dz*dz)));
  const ox=x-a.x-t*dx,oz=z-a.z-t*dz,d=ox*ox+oz*oz;
  if(d<best){best=d;index=i;frac=t;side=Math.sign(-dz*ox+dx*oz);}
 }
 return {index,frac,distance:Math.sqrt(best),side};
}
const xs=centers.map(p=>p.x),zs=centers.map(p=>p.z), xmin=Math.min(...xs),xmax=Math.max(...xs),zmin=Math.min(...zs),zmax=Math.max(...zs);
const ratio=Math.min(67/(xmax-xmin),91/(zmax-zmin));
export function mapPoint(x,z){return [43+(x-(xmin+xmax)/2)*ratio,56+(z-(zmin+zmax)/2)*ratio];}
export const mapPath=centers.filter((_,i)=>i%3===0).map((p,i)=>`${i?'L':'M'}${mapPoint(p.x,p.z).map(v=>v.toFixed(2)).join(' ')}`).join(' ')+'Z';
// A localized tighter inside verge preserves space around the low-radius S section.
export function railOffset(i,side){const p=centers[wrap(i)];return side*(11.7-2.3*Math.exp(-((p.x-29)**2+(p.z+18)**2)/390));}
