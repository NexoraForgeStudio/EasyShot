export type Focus={x:number;y:number;size:number};
type Candidate=Focus&{score:number};

// Evaluate the fixed-depth pixel comparison trees of the MIT Pico v3 cascade.
export function faceDetector(model:Uint8Array){
  const data=new DataView(model.buffer,model.byteOffset,model.byteLength);
  const depth=data.getInt32(8,true),trees=data.getInt32(12,true);
  if(depth!==6||trees!==468||data.byteLength!==16+trees*512) throw Error('Invalid Pico model');
  return function detect(pixels:Uint8Array,w:number,h:number,previous?:Focus,faces?:Focus[]){
    const hits:Candidate[]=[];
    for(let size=Math.max(24,Math.floor(Math.min(w,h)*.12));size<Math.min(w,h);size=Math.ceil(size*1.13)){
      const r=Math.ceil(size/2),step=Math.max(2,Math.floor(size*.085));
      for(let y=r;y<h-r;y+=step) for(let x=r;x<w-r;x+=step){
        let score=0,base=16;
        for(let tree=0;tree<trees;tree++,base+=512){
          let leaf=1;
          for(let level=0;level<depth;level++){
            const i=base+4*(leaf-1);
            const a=(y+((data.getInt8(i)*size)>>8))*w+x+((data.getInt8(i+1)*size)>>8);
            const b=(y+((data.getInt8(i+2)*size)>>8))*w+x+((data.getInt8(i+3)*size)>>8);
            leaf=2*leaf+Number(pixels[a]<=pixels[b]);
          }
          score+=data.getFloat32(base+252+(leaf-64)*4,true);
          const threshold=data.getFloat32(base+508,true);
          if(score<=threshold) break;
          if(tree===trees-1) hits.push({x:x/w,y:y/h,size:size/w,score:score-threshold});
        }
      }
    }
    const ranked:Candidate[]=[];
    let best:Focus|undefined,confidence=0;
    for(const seed of hits){
      const local=hits.filter(p=>Math.hypot(p.x-seed.x,p.y-seed.y)<seed.size*.32);
      const total=local.reduce((sum,p)=>sum+p.score,0);
      if(total<10) continue;
      const mean=(key:keyof Focus)=>local.reduce((sum,p)=>sum+p.score*p[key],0)/total;
      const face={x:mean('x'),y:mean('y'),size:mean('size')};
      const distance=previous?Math.hypot(face.x-previous.x,face.y-previous.y):0;
      if(previous&&(distance>Math.max(.2,previous.size)||face.size/previous.size>2.1||face.size/previous.size<.45)) continue;
      const rank=Math.log1p(total)+face.size*2-distance*14;
      if(faces) ranked.push({...face,score:rank});
      if(rank>confidence){confidence=rank;best=face;}
    }
    if(faces) for(const face of ranked.sort((a,b)=>b.score-a.score)){
      if(faces.length===8) break;
      if(!faces.some(p=>Math.hypot(p.x-face.x,(p.y-face.y)*h/w)<Math.max(p.size,face.size)*.65)) faces.push(face);
    }
    return best;
  };
}
