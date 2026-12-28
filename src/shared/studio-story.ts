import type { StudioShot } from './model.ts';

export type StoryBeat={shot:number;line:string};
export type Story={opening:StoryBeat;development:StoryBeat[];ending:StoryBeat};

export function storyArc(story:Story,shots:StudioShot[],brief=""){
  const used=new Set<number>();
  const beats:StoryBeat[]=[];
  for(const beat of [story.opening,...story.development,story.ending]){
    if(!shots[beat.shot-1]||used.has(beat.shot)) continue;
    beats.push(beat);
    used.add(beat.shot);
  }
  if(beats.length<Math.min(3,shots.length)){
    const extras=shots.map((_,i)=>i+1).filter(n=>!used.has(n));
    for(const shot of extras){
      beats.splice(Math.max(0,beats.length-1),0,{shot,line:shots[shot-1].label});
      if(beats.length>=3) break;
    }
  }
  const match=brief.match(/([一二两三四五六七八]|[1-8])\s*(?:个)?(?:镜头|段|shots?)/i);
  const count=match?(Number(match[1])||'一二三四五六七八'.indexOf(match[1].replace('两','二'))+1):0;
  if(count>=2&&beats.length>count){
    return [beats[0],...beats.slice(1,count-1),beats.at(-1)!];
  }
  return count===1?beats.slice(0,1):beats;
}

// Optimize the entire sequence, keeping the model's beats as a preference.
// Explicit non-linear briefs keep their model order.
export function continuity(beats:StoryBeat[],shots:StudioShot[],brief:string){
  if(beats.length<2||shots.length<beats.length||/倒叙|闪回|逆序|flashback|reverse/i.test(brief)) return beats;
  const chronological=/按时间|顺叙|原顺序|chronological/i.test(brief);
  if(!chronological&&/开场|结尾|先.+再|opening|ending|start with/i.test(brief)) return beats;
  const related=(a:StudioShot,b:StudioShot)=>{
    const terms=a.label.toLowerCase().match(/[a-z]{4,}|[一-龥]{2}/g)??[];
    return terms.filter(x=>b.label.toLowerCase().includes(x)).length;
  };
  type Path={value:number;ids:number[]};
  let paths:Path[]=[];
  for(const [k,beat] of beats.entries()){
    const wanted=shots[beat.shot-1];
    const row:Path[]=[];
    for(const [j,shot] of shots.entries()){
      const previous=k?paths.slice(0,j):[{value:0,ids:[]}];
      let best:Path={value:-Infinity,ids:[]};
      for(const path of previous){
        if(!Number.isFinite(path.value)) continue;
        const last=shots[path.ids.at(-1)!];
        const affinity=related(wanted,shot);
        let value=path.value+shot.interest*.25+(shot===wanted?6:Math.min(4,affinity));
        if(chronological){
          const progress=(shot.at-shots[0].at)/Math.max(1,shots.at(-1)!.at-shots[0].at);
          value-=Math.abs(progress-k/(beats.length-1))*34;
        }
        if(shot.quality!==undefined){
          value+=(shot.quality-60)/10;
          if(shot.critique?.scale==='wide'&&!k) value+=1.5;
          if(last?.critique&&last.critique.scale!==shot.critique?.scale) value+=1;
        }
        if(last){
          const gap=shot.at-last.at;
          const delta=shot.thumbnail&&last.thumbnail?shot.thumbnail.reduce((d,x,i)=>d+Math.abs(x-last.thumbnail![i]),0)/shot.thumbnail.length:Infinity;
          if(delta<12||gap<650||last.label===shot.label) value-=10;
          else value+=Math.min(2,related(last,shot)) - Math.abs(last.x-shot.x)/60;
        }
        if(chronological&&((k===0&&j===0)||(k===beats.length-1&&j===shots.length-1))) value+=14;
        if(value>best.value) best={value,ids:[...path.ids,j]};
      }
      row.push(best);
    }
    paths=row;
  }
  const selected=paths.sort((a,b)=>b.value-a.value)[0].ids;
  return selected.map((j,i)=>beats[i].shot===j+1?beats[i]:{shot:j+1,line:shots[j].label});
}
