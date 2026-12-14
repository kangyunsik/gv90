const clamp=(n,lo=0,hi=1)=>Math.min(hi,Math.max(lo,n));
export function soundTargets({speed=0,load=0,slip=0,rough=0,interior=false,running=true}={}){
 const vel=clamp(speed/140), turn=clamp(slip), shoulder=clamp(rough), roll=clamp((speed-2)/89), inside=interior?.75:1;
 const active=running?1:0;
 return {hz:74+vel*324+load*22,motor:active*inside*(.014*roll+.115*load*clamp((speed+12)/30)),
  roadHz:125+7.2*speed+shoulder*270,road:active*inside*roll**.8*(.13+shoulder*.15),
  skidHz:690+310*turn+1.8*speed,skid:active*inside*clamp((turn-.06)/.94)*(.105-shoulder*.058)};
}
function noise(context){
 const sr=context.sampleRate,n=Math.round(sr*2.3),k=Math.round(sr*.034);const b=context.createBuffer(1,n, sr), a=b.getChannelData(0);let seed=871213, low=0;
 for(let i=0;i<n;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const x=seed/2147483648-1;low=.80*low+.20*x;a[i]=.67*x+.33*low;}
 for(let i=0;i<k;i++){const t=i/k;a[i]=(1-t)*a[n-k+i]+t*a[i];}
 return {b,n:n-k};
}
export function createDriveAudio(context,destination){
 const sources=[],nodes=[], make=(method)=>{const n=context[method]();nodes.push(n);return n;};
 const out=make('createGain');out.gain.value=.76;out.connect(destination);
 const motor=make('createGain');motor.gain.value=0;motor.connect(out);
 const cutoff=make('createBiquadFilter');cutoff.type='lowpass';cutoff.frequency.value=1740;cutoff.Q.value=.62;cutoff.connect(motor);
 const harmonics=[[1,'triangle',.58],[2,'sine',.25],[3.01,'sine',.091],[5.03,'sine',.040]].map(([ratio,type,level])=>{
  const osc=make('createOscillator'),amp=make('createGain');osc.type=type;osc.frequency.value=74*ratio;amp.gain.value=level;osc.connect(amp).connect(cutoff);osc.start();sources.push(osc);return {ratio,osc};
 });
 const {b,n}=noise(context);
 function noiseLayer(type,frequency,q,output){
  const node=make('createBufferSource'),f=make('createBiquadFilter');node.buffer=b;node.loop=true;node.loopEnd=n/context.sampleRate;f.type=type;f.frequency.value=frequency;f.Q.value=q;node.connect(f).connect(output);node.start();sources.push(node);return f;
 }
 const road=make('createGain');road.gain.value=0;road.connect(out);
 const roadFilter=noiseLayer('lowpass',185,.75,road);
 const skid=make('createGain');skid.gain.value=0;skid.connect(out);
 const skFilter=noiseLayer('bandpass',760,4.7,skid);
 const chirp=make('createOscillator'),edge=make('createGain');chirp.type='sine';chirp.frequency.value=840;edge.gain.value=.14;chirp.connect(edge).connect(skid);chirp.start();sources.push(chirp);
 let latest=null;
 function update(frame,at=context.currentTime){
  latest=soundTargets(frame);const s=latest;
  for(const h of harmonics)h.osc.frequency.setTargetAtTime(s.hz*h.ratio,at,.067);
  motor.gain.setTargetAtTime(s.motor,at,.057);cutoff.frequency.setTargetAtTime(820+s.hz*2.6,at,.10);
  roadFilter.frequency.setTargetAtTime(s.roadHz,at,.095);road.gain.setTargetAtTime(s.road,at,.082);
  skFilter.frequency.setTargetAtTime(s.skidHz,at,.057);chirp.frequency.setTargetAtTime(s.skidHz*1.19,at,.060);skid.gain.setTargetAtTime(s.skid,at,.068);
 }
 return {update,read:()=>latest,dispose(){for(const s of sources){try{s.stop();}catch{}}for(const n of nodes)n.disconnect();}};
}
