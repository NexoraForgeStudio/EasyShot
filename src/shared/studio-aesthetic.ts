export type Critique={
  framing:number; lighting:number; separation:number;
  scale:'wide'|'medium'|'close'; crowded:boolean;
};

export function aestheticScore(critique:Critique,thumbnail:number[]){
  const {framing,lighting,separation}=critique;
  const luma=[];
  for(let i=0;i<thumbnail.length;i+=3) luma.push(thumbnail[i]*.2126+thumbnail[i+1]*.7152+thumbnail[i+2]*.0722);
  const clipped=luma.filter(v=>v<6||v>249).length/Math.max(1,luma.length);
  const mean=luma.reduce((a,b)=>a+b,0)/Math.max(1,luma.length);
  const variance=luma.reduce((v,x)=>v+(x-mean)**2,0)/Math.max(1,luma.length);
  const penalty=clipped*55+(variance<40?35:0);
  return Math.max(0,Math.round(8*framing+6*lighting+6*separation-penalty));
}
