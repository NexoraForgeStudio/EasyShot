import type {Focus} from './studio-track.ts';

export type Person=Focus&{appearance:number[]};
type Track={id:number;anchor:number[];last:Person;vx:number;miss:number;seen:number};
export function describePerson(face:Focus,pixels:Uint8ClampedArray,w:number,h:number):Person{
  const appearance:number[]=[];
  // Average coarse patches at the hair, face boundary and shirt. No crops are saved.
  for(const dy of [-.38,.1,.95,1.32]) for(const dx of [-.38,0,.38]){
    const rgb=[0,0,0];
    let n=0;
    const cx=Math.round((face.x+dx*face.size)*w),cy=Math.round(face.y*h+dy*face.size*w);
    const radius=Math.ceil(face.size*w*.12);
    for(let y=Math.max(0,cy-radius);y<=Math.min(h-1,cy+radius);y+=2)
      for(let x=Math.max(0,cx-radius);x<=Math.min(w-1,cx+radius);x+=2){
        for(let c=0;c<3;c++) rgb[c]+=pixels[(y*w+x)*4+c];
        n++;
      }
    const mean=(rgb[0]+rgb[1]+rgb[2])/3;
    const patch=rgb.map(v=>n?(v-mean*.78)*1.6/n:NaN);
    appearance.push(...patch);

  }
  return {...face,appearance};
}

function difference(a:number[],b:number[]){
  let sum=0,n=0;
  for(let i=0;i<a.length;i++) if(Number.isFinite(a[i]+b[i])){
    // The central shirt patch is more stable than the silhouette across cuts.
    const weight=i>=30&&i<33?11:1;
    sum+=weight*Math.abs(a[i]-b[i]);n+=weight;
  }
  return n?sum/n:Infinity;
}

export class Cast {
  private tracks:Track[]=[];
  private counter=0;
  lead=0;
  private mode:'left'|'right'|'group'|'auto'; constructor(mode:Cast['mode']){this.mode=mode;}
  cut(){for(const t of this.tracks){t.miss=10;t.vx=0;}}
  update(people:Person[]){
    const pairs=this.tracks.flatMap(t=>people.map(p=>{
      const d=difference(t.anchor,p.appearance);
      const jump=Math.hypot(t.last.x+t.vx-p.x,t.last.y-p.y);
      const cost=t.miss>=4?d+20:d+jump*55;
      return {p,t,cost};
    })).filter(pair=>pair.cost<32).sort((a,b)=>a.cost-b.cost);
    const used=new Set<Person>(),active=new Set<Track>();
    for(const {p,t,cost} of pairs){
      if(used.has(p)||active.has(t)) continue;
      if(t.miss>=4&&pairs.some(other=>other.t===t&&other.p!==p&&other.cost<cost+3)) continue;
      t.vx=t.miss?0:(p.x-t.last.x)*.7+t.vx*.3;
      t.last=p;t.miss=0;t.seen++;
      active.add(t);used.add(p);
    }
    for(const t of this.tracks) if(!active.has(t)) t.miss++;
    this.tracks=this.tracks.filter(t=>t.id===this.lead||t.miss<15);
    for(const p of people) if(!used.has(p)&&this.tracks.length<32){
      const t={id:++this.counter,anchor:p.appearance,last:p,vx:0,miss:0,seen:1};
      this.tracks.push(t);active.add(t);
    }
    const stable=[...active].filter(t=>t.seen>=2);
    if(!stable.length) return;
    if(this.mode==='group'){
      const xs=stable.map(t=>t.last.x);
      return {x:(Math.min(...xs)+Math.max(...xs))/2,y:stable.reduce((v,t)=>v+t.last.y,0)/stable.length,size:Math.max(...xs)-Math.min(...xs)};
    }
    if(!this.lead){
      if(this.mode!=='auto') stable.sort((a,b)=>(a.last.x-b.last.x)*(this.mode==='left'?1:-1));
      this.lead=stable[0].id;
    }
    return stable.find(t=>t.id===this.lead)?.last;
  }
}
