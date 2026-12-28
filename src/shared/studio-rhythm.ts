// Measure transient energy in ten-millisecond windows. Correlate the onset
// envelope rather than waveform samples so pitch does not drive tempo.
export function detectBeats(samples:Float32Array,rate:number){
  const hop=Math.max(1,Math.round(rate/100));
  const onset:number[]=[];
  let last=0;
  for(let i=0;i+hop<=samples.length;i+=hop){
    let energy=0;
    for(let j=i;j<i+hop;j++){
      const delta=samples[j]-(samples[j-1]??0);
      energy+=samples[j]**2+delta*delta*3;
    }
    const current=Math.sqrt(energy/hop);
    onset.push(Math.max(0,current-last));last=current;
  }
  const smooth=onset.map((x,i)=>x+(onset[i-1]??0)*.6+(onset[i+1]??0)*.6);
  let period=0,best=.14;
  for(let lag=33;lag<=Math.min(90,Math.floor(smooth.length/3));lag++){
    let dot=0,left=0,right=0;
    for(let i=lag;i<smooth.length;i++){
      const a=smooth[i],b=smooth[i-lag];
      dot+=a*b;left+=a*a;right+=b*b;
    }
    const similarity=dot/Math.sqrt(left*right);
    if(similarity>best){best=similarity;period=lag;}
  }
  if(!period) return [];
  const phases=Array.from({length:period},()=>0);
  smooth.forEach((v,i)=>phases[i%period]+=v);
  const phase=phases.indexOf(Math.max(...phases));
  const beats:number[]=[];
  for(let i=phase;i<smooth.length;i+=period){
    let peak=i;
    for(let j=Math.max(0,i-5);j<Math.min(i+6,smooth.length);j++) if(smooth[j]>smooth[peak]) peak=j;
    beats.push(Math.round(peak*hop*1000/rate));
  }
  return beats;
}

export function snapCut(beats:number[],ideal:number,min:number,max:number){
  const nearest=beats.filter(ms=>ms>=min&&ms<=max&&Math.abs(ms-ideal)<=450)
    .sort((a,b)=>Math.abs(a-ideal)-Math.abs(b-ideal))[0];
  return nearest??Math.min(max,ideal);
}
