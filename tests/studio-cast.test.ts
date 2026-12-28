import test from 'node:test';
import assert from 'node:assert/strict';
import {Cast,describePerson} from '../src/shared/studio-cast.ts';
import {faceDetector} from '../src/shared/studio-track.ts';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
test('lead survives a crossing, absence and cut without switching to a different shirt',()=>{
  const cast=new Cast('left');
  const p=(x:number,c:number)=>({x,y:.4,size:.2,appearance:[c]});
  for(const x of [.2,.3,.4,.55,.65]){
    const hit=cast.update([p(1-x,170),p(x,70)]);
    if(x>.2) assert.equal(hit?.x,x);
  }
  cast.cut();
  assert.equal(cast.update([p(.2,170)]),undefined);
  assert.equal(cast.update([p(.8,70)])?.x,.8);
});
test('two actors swap positions after the street cut',{skip:!process.env.EASYSHOT_CAST},()=>{
  const detect=faceDetector(readFileSync('src/assets/pico/facefinder.bin'));
  const cast=new Cast('left'),group=new Cast('group');
  for(const at of [0,66,108]){
    cast.cut();group.cut();
    const n=256*144;
    const data=execFileSync('ffmpeg',['-v','error','-ss',String(at),'-i',process.env.EASYSHOT_CAST!,'-t','5','-vf','fps=5,scale=256:144','-pix_fmt','rgba','-f','rawvideo','-'],{maxBuffer:5e6});
    const positions:number[]=[],centers:number[]=[];
    for(let i=0;i<25;i++){
      const pixels=new Uint8ClampedArray(data.buffer,data.byteOffset+i*n*4,n*4);
      const faces:import('../src/shared/studio-track.ts').Focus[]=[];
      detect(Uint8Array.from({length:n},(_,j)=>(pixels[j*4]+2*pixels[j*4+1]+pixels[j*4+2])>>2),256,144,undefined,faces);
      const people=faces.map(f=>describePerson(f,pixels,256,144));
      const lead=cast.update(people),pair=group.update(people);
      if(lead) positions.push(lead.x);
      if(pair&&pair.size>.3) centers.push(pair.x);
    }
    console.log(at,positions.length,centers.length,positions.slice(0,3));
    if(at===66){assert.equal(positions.length,0);continue;}
    assert.ok(positions.length>=8&&positions.every(x=>at?x>.55:x<.45));
    assert.ok(centers.length>=6&&centers.every(x=>Math.abs(x-.5)<.12));
  }
});
