// Spread the visual budget over time so a busy intro cannot exhaust it.
export function coverage<T extends {at:number;change:number}>(frames:T[],limit:number){
  const sorted=[...frames].sort((a,b)=>a.at-b.at);
  if(sorted.length<=limit) return sorted;
  const start=sorted[0].at,span=sorted.at(-1)!.at-start+1;
  const bins=new Map<number,T>();
  for(const frame of sorted){
    const key=Math.floor((frame.at-start)*limit/span);
    if((bins.get(key)?.change??-1)<frame.change) bins.set(key,frame);
  }
  const kept=new Set(bins.values());
  for(const frame of [...sorted].sort((a,b)=>b.change-a.change)){
    if(kept.size>=limit) break;
    kept.add(frame);
  }
  return sorted.filter(f=>kept.has(f));
}

export function shotBudget(duration:number){
  return Math.min(32,Math.max(6,Math.ceil(duration/15000)));
}

// Only expand simple place names. Object and action queries must not inherit
// a match just because they share the same background.
const places=[
  /道路|马路|街道|街头|路面|公路|步道|人行道|\b(?:street|road|sidewalk|pathway)s?\b/i,
  /办公室|办公区|\boffices?\b/i,
  /海滩|沙滩|\bbeach(?:es)?\b/i,
  /公园|\bparks?\b/i,
];

export function recoverPlaces(query:string,frames:{thumbnail:number[]}[],shots:{label:string;interest:number}[]){
  const place=query.trim().replace(/^(?:户外|室外|室内)的?/,'').replace(/^(?:an? |the )?(?:outdoor |indoor )?/i,'');
  const object=[/电脑|计算机|\b(?:computer|laptop)s?\b/i,/玩具|\btoys?\b/i,/行人|\bpedestrians?\b/i]
    .find(pattern=>pattern.exec(query.trim())?.[0]===query.trim());
  if(object) for(const shot of shots) if(object.test(shot.label)) shot.interest=Math.max(shot.interest,6);
  const term=places.find(pattern=>pattern.exec(place)?.[0]===place);
  if(!term) return;
  const anchors=shots.flatMap((shot,i)=>term.test(shot.label)||shot.interest>=6?[frames[i].thumbnail]:[]);
  shots.forEach((shot,i)=>{
    if(shot.interest>=6) return;
    const pixels=frames[i].thumbnail;
    if(anchors.some(ref=>ref.length===pixels.length&&pixels.length>0&&
      ref.reduce((d,x,j)=>d+Math.abs(x-pixels[j]),0)/pixels.length<10)) shot.interest=6;
  });
}

// Prefer sustained local movement over slates, a single cut or a full-frame flash.
export function takeScore(samples:number[][]){
  const motion=samples.slice(1).map((frame,i)=>{
    let changed=0;
    for(let k=0;k<frame.length;k+=3){
      if(Math.abs(frame[k]-samples[i][k])>26) changed++;
    }
    const fraction=changed*3/frame.length;
    return Math.max(0,Math.min(fraction/.22,(.85-fraction)/.4,1));
  });
  return Math.min(...motion)*.7+Math.max(...motion)*.3;
}

// Keep the original shot numbers for the editor and cut boundaries. Only narrow
// the director's choices when the brief explicitly asks for visual variety.
export function directorCandidates(frames:{thumbnail?:number[]}[],brief:string) {
  const all=frames.map((_,index)=>index);
  if (!/不同.{0,5}(?:镜头|场景|画面)|避免重复|不重复|different (?:shots|scenes)|distinct (?:shots|scenes)|avoid repeats/i.test(brief)
    || /(?:镜头|shot)\s*#?\d|#\d|故事|叙事|起承转合|连贯|顺叙|电影级|story|narrative|continuity|cinematic edit/i.test(brief)) return all;
  const kept:number[]=[];
  for(const index of all) {
    const pixels=frames[index].thumbnail;
    if(pixels?.length && kept.some(i=>{
      const ref=frames[i].thumbnail;
      return ref?.length===pixels.length && ref.reduce((sum,c,j)=>sum+Math.abs(c-pixels[j]),0)/pixels.length<10;
    })) continue;
    kept.push(index);
  }
  return kept;
}
