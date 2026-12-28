export type Plot={kind:'顺叙'|'倒叙'|'插叙';order:number[];lines:string[]};

export function restructure(brief:string){
  if(/不要重构|单版|不重剪|single cut|原顺序|按时间|按原片|仅顺叙|chronological only|开场是|结尾是|start with|end with/i.test(brief)) return false;
  return /编剧|screenwriter|重构|不同叙事|多种叙事|多版故事|多线叙事|电影级自动剪辑|大片|rebuild the story|narrative variants|story variants/i.test(brief);
}

// Keep the two endpoints as evidence. Let the director choose a new supporting
// event, then make the reveal and the cut back to the setup explicit.
export function plotSlots(base:number[],pass:number,available:number,allowNew:boolean){
  const sorted=Array.from(new Set(base)).sort((a,b)=>a-b);
  if(sorted.length<3) throw Error('Three distinct shots required');
  const opening=sorted[0],ending=sorted.at(-1)!;
  if(sorted.length>=5){
    // Recast each interior beat within disjoint chronological windows.
    const chapters=sorted.map((id,i)=>{
      if(!allowNew||!i||i===sorted.length-1) return [id];
      const lo=Math.floor((sorted[i-1]+id)/2)+1;
      const hi=Math.floor((id+sorted[i+1])/2);
      return Array.from({length:hi-lo+1},(_,j)=>lo+j);
    });
    const hook=chapters.splice(pass===1?chapters.length-1:chapters.length-2,1);
    return {kind:pass===1?'倒叙' as const:'插叙' as const,slots:[...hook,...chapters]};
  }
  const middle=sorted.slice(1,-1);
  const pivot=middle.splice(Math.floor(middle.length/2),1)[0];
  const candidates=allowNew?Array.from({length:available},(_,i)=>i+1)
    .filter(id=>id>opening&&id<ending&&!sorted.includes(id)):[];
  const bridge=candidates.length?candidates:[pivot];
  const slots=pass===1?[[ending],[opening],...middle.map(id=>[id]),bridge]:
    [bridge,[opening],...middle.map(id=>[id]),[ending]];
  return {kind:pass===1?'倒叙' as const:'插叙' as const,slots};
}
