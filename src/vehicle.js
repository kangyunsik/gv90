export const CENTRE_Y=.64;
const rest=.317, radius=.430;
const WHEELS=[[-.855,-1.680],[.855,-1.680],[-.855,1.565],[.855,1.565]];
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const sm=(a,b,d,h)=>b+(a-b)*Math.exp(-d*h);
export function steeringLimit(kmh,low=24,fast=.57){
 const t=clamp((kmh-35)/70,0,1), blend=t*t*(3-2*t);
 return (low*Math.PI/180)/(1+Math.pow(kmh/47,1.42)*.78)*(1-(1-fast)*blend);
}
export function createVehicle(world,R,start,ground){
 const body=world.createRigidBody(R.RigidBodyDesc.dynamic().setCanSleep(false).setCcdEnabled(true).setLinearDamping(.07).setAngularDamping(1.25));
 const collider=world.createCollider(R.ColliderDesc.roundCuboid(.85,.27,2.38,.10).setMass(2050).setFriction(.28).setRestitution(.14).setTranslation(0,.04,0),body);
 const wheels=world.createVehicleController(body);wheels.indexUpAxis=1;wheels.setIndexForwardAxis=2;
 for(const [i,[x,z]] of WHEELS.entries()){
  wheels.addWheel({x,y:.03,z},{x:0,y:-1,z:0},{x:1,y:0,z:0},rest,radius);
  wheels.setWheelMaxSuspensionTravel(i,.135);wheels.setWheelSuspensionCompression(i,5.0);wheels.setWheelSuspensionRelaxation(i,4.2);wheels.setWheelMaxSuspensionForce(i,16000);wheels.setWheelSideFrictionStiffness(i,i<2?1.17:1.25);
 }
 let steer=0,speed=0,gear='n',impact=0,round=0,driven=false,reverseIntent=0,hits=0,wasTouching=false,slip=0;
 const groundOnly=c=>c.handle===ground.handle;
 function reset(p=start){
  body.setTranslation({x:p.x,y:CENTRE_Y+.025,z:p.z},true);body.setRotation({x:0,y:Math.sin(p.yaw/2),z:0,w:Math.cos(p.yaw/2)},true);body.setLinvel({x:0,y:0,z:0},true);body.setAngvel({x:0,y:0,z:0},true);body.resetForces(true);body.resetTorques(true);
  steer=0;speed=0;gear='n';impact=0;round=0;driven=false;reverseIntent=0;hits=0;wasTouching=false;slip=0;
 }
 function step(dt,cmd,tune,off){
  const r=body.rotation(), v=body.linvel(); const fx=-2*(r.x*r.z+r.w*r.y),fz=-(1-2*(r.x*r.x+r.y*r.y));
  const lon=v.x*fx+v.z*fz; const kmh=Math.hypot(v.x,v.z)*3.6;
  const max=steeringLimit(kmh,tune.steer,tune.fastSteer);
  steer=sm(steer,-cmd.steer*max,dt,cmd.steer?8:11);
  let thrust=0,brake=0;
  if(cmd.hard) brake=120;
  else if(cmd.go>.07){
   reverseIntent=0;
   if(lon<-.45)brake=96;
   else{const limit=off?50:tune.speed;thrust=tune.thrust*cmd.go*(.44+.56*Math.max(0,1-kmh/limit))*clamp((limit+4-kmh)/9,0,1);gear='d';}
  }else if(cmd.back>.07){
   if(lon>.9){brake=78;reverseIntent=0;}
   else{reverseIntent+=dt;if(reverseIntent>.22&&lon<.75){thrust=-tune.thrust*.48*cmd.back*clamp((29-kmh)/6,0,1);gear='r';}else brake=52;}
  }else{brake=kmh<1.4?12:2.45;reverseIntent=0;}
  if(!cmd.go&&!cmd.back&&kmh<.55)gear='n';
  for(let i=0;i<4;i++){
   wheels.setWheelSuspensionStiffness(i,tune.spring);wheels.setWheelFrictionSlip(i,tune.grip*(off ? .49 : 1));
   wheels.setWheelSteering(i,i<2?steer:0);wheels.setWheelEngineForce(i,thrust*(i<2 ? .97 : 1.03));wheels.setWheelBrake(i,brake);
  }
  // Rolling resistance on gravel is intentionally higher than on the asphalt.
  if(off)body.applyImpulse({x:-v.x*dt*570,y:0,z:-v.z*dt*570},true);
  wheels.updateVehicle(dt,undefined,undefined,groundOnly);world.step();
  const newV=body.linvel();let touching=false;
  world.contactPairsWith(collider,other=>{if(other.handle===ground.handle)return;world.contactPair(collider,other,manifold=>{if(manifold.numSolverContacts()>0)touching=true;});});
  if(touching&&!wasTouching){hits++;impact=.9;}else impact=Math.max(0,impact-dt);
  wasTouching=touching;
  speed=Math.hypot(newV.x,newV.z)*3.6;
  const cross=Math.abs(newV.x*fz-newV.z*fx), sideRatio=cross/Math.max(1,speed/3.6);
  const tireSlip=Math.max(clamp((sideRatio-.07)*4.3,0,1),cmd.hard?clamp((speed-26)/67,0,.72):0);
  slip=sm(slip,tireSlip*clamp((speed-9)/30,0,1),dt,12);
  if(speed>1.2)driven=true;if(driven)round+=dt;
 }
 reset();
 return {body,wheels,step,reset,get steer(){return steer},get speed(){return speed},get gear(){return gear},get impact(){return impact},get time(){return round},get hits(){return hits},get slip(){return slip}};
}
