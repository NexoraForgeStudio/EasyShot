import {Cast,describePerson} from './shared/studio-cast';
import cascade from './assets/pico/facefinder.bin?url&inline';
import {faceDetector,type Focus} from './shared/studio-track';
import {defaultRecordingComposition} from './shared/recording-composition';
import type {RecordingTimeline,RecordingProject} from './shared/model';

const detect=faceDetector(Uint8Array.from(atob(cascade.split(',')[1]),c=>c.charCodeAt(0)));
export async function trackPeople(project:RecordingProject,timeline:RecordingTimeline,prompt='',cinematicDraft=false,chronologicalAnchor=false){
  const mode=/左侧|左边|leftmost|on the left/i.test(prompt)?'left':/右侧|右边|rightmost|on the right/i.test(prompt)?'right':/多人|双人|群像|group|both people/i.test(prompt)?'group':'auto';
  const cast=/多人|双人|群像|主角|身份|同一人|same person|protagonist/i.test(prompt)||mode!=='auto'?new Cast(mode):undefined;
  const composition=timeline.composition??=defaultRecordingComposition(project.video);
  const members=project.sources??[{id:project.id,durationMs:project.durationMs,role:timeline.source}];
  let offset=0,tracked=0;
  const ranges=members.map(member=>{
    const range={member,offset};offset+=member.durationMs;return range;
  });
  const jobs=timeline.segments.flatMap(clip=>ranges.flatMap(({member,offset},index)=>{
    const start=Math.max(clip.start,offset),end=Math.min(clip.end,offset+member.durationMs);
    if(end-start<500) return [];
    return [{clip,member,offset,request:{member:index,start:start-offset,end:end-offset}}];
  }));
  // A flashback can open on a different person. Choose the original lead
  // before tracking the remaining source ranges in a reordered candidate.
  if(chronologicalAnchor) jobs.sort((a,b)=>a.offset+a.request.start-b.offset-b.request.start);
  const strong=/back.only|rear.only|纯背面|背影|背面跟踪|rear view|from behind|换装|遮挡|交叉|身份|同一人|锁定主角|identity lock|outfit change|same person|body tracking/i.test(prompt);
  let paths:[number,number,number][][]|undefined;
  if(strong&&jobs.length){
    const side=mode==='group'?'auto':mode;
    const rear=/背影|背面跟踪|全身跟踪|交叉跟踪|body tracking|rear view|from behind/i.test(prompt);
    const bridge=/换装|同一人|身份|same person|outfit change|identity lock/i.test(prompt);
    const wardrobe=/纯背影|纯背面|back.only|rear.only/i.test(prompt)&&/换装|换衣|outfit change|change of clothes/i.test(prompt);
    const response=await window.easyshot.studioIdentity(project.id,jobs.map(job=>job.request),
      wardrobe?'wardrobe'+side:rear?(bridge?'hybrid':'body')+side:side,timeline.source);
    if(!response.ok) throw Error(response.error);
    paths=response.value;
  }
  for(const [index,{clip,member,offset}] of jobs.entries()){
    if(clip.end<=offset||clip.start>=offset+member.durationMs) continue;
    cast?.cut();
    const video=document.createElement('video');
    video.crossOrigin='anonymous';video.muted=true;
    const canvas=new OffscreenCanvas(256,192);
    const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
    const wait=(event:string,run:()=>void)=>new Promise<void>((resolve,reject)=>{
      const finish=()=>{clearTimeout(timer);video.removeEventListener(event,ok);video.removeEventListener('error',fail);};
      const ok=()=>{finish();resolve();},fail=()=>{finish();reject(Error('Frame unavailable'));};
      const timer=setTimeout(fail,10000);
      video.addEventListener(event,ok);video.addEventListener('error',fail);run();
    });
    try{
      await wait('loadeddata',()=>{video.src='easyshot-media://recording/'+member.id+(member.role==='screen'?'/screen':'');});
      canvas.height=Math.max(32,Math.min(384,Math.round(256*video.videoHeight/video.videoWidth)));
      {
        const start=Math.max(clip.start,offset),end=Math.min(clip.end,offset+member.durationMs);
        if(end-start<500) continue;
        const existing=composition.zooms.find(z=>z.start<end&&z.end>start);
        if(existing&&(!existing.cinematic||existing.start!==start||existing.end!==end)) continue;
        if(!existing&&composition.zooms.length>=64) continue;
        const count=Math.min(240,Math.ceil((end-start)/200));
        const path=[];
        let target:Focus|undefined,missed=0;
        if(paths){
          const scale=Math.min(project.video.width/video.videoWidth,project.video.height/video.videoHeight);
          const pieces:{at:number;x:number;y:number}[][]=[];
          for(const [at,u,v] of paths[index]){
            const last=pieces.at(-1)?.at(-1);
            if(!last||(at-last.at)*(end-start)>Math.max(1100,(end-start)/count*2.5)) pieces.push([]);
            pieces.at(-1)!.push({at,x:.5+(u-.5)*video.videoWidth*scale/project.video.width,y:.5+(v-.5)*video.videoHeight*scale/project.video.height});
          }
          if(existing&&cinematicDraft) composition.zooms.splice(composition.zooms.indexOf(existing),1);
          else if(existing) continue;
          for(const piece of pieces){
            const from=Math.max(start,Math.round(start+piece[0].at*(end-start)-150));
            const to=Math.min(end,Math.round(start+piece.at(-1)!.at*(end-start)+150));
            if(piece.length<2||to-from<500||composition.zooms.length>=64) continue;
            const subject=piece.map(p=>({...p,at:(start+p.at*(end-start)-from)/(to-from)}));
            composition.zooms.push({start:from,end:to,transition:Math.min(450,Math.floor((to-from)/3)),scale:1.35,x:.5,y:.5,follow:false,cinematic:true,subject});
            tracked++;
          }
          continue;
        }
        for(let i=0;i<count;i++){
          const at=(i+.5)/count;
          await wait('seeked',()=>{video.currentTime=(start-offset+at*(end-start))/1000;});
          const {width:w,height:h}=canvas;
          ctx.drawImage(video,0,0,w,h);
          const pixels=ctx.getImageData(0,0,w,h).data,gray=new Uint8Array(w*h);
          for(let j=0;j<gray.length;j++) gray[j]=(pixels[j*4]+2*pixels[j*4+1]+pixels[j*4+2])>>2;
          const faces:Focus[]=[];
          const single=detect(gray,w,h,cast?undefined:target,cast?faces:undefined);
          const next=cast?cast.update(faces.map(f=>describePerson(f,pixels,w,h))):single;
          if(!next){if(++missed>=5) target=undefined;continue;}
          missed=0;
          target=target?{...next,x:target.x*.48+next.x*.52,y:target.y*.48+next.y*.52}:next;
          // Compound members are letterboxed to the first member's canvas.
          const scale=Math.min(project.video.width/video.videoWidth,project.video.height/video.videoHeight);
          const x=.5+(target.x-.5)*video.videoWidth*scale/project.video.width;
          const y=.5+(target.y-.5)*video.videoHeight*scale/project.video.height;
          path.push({at,x,y});
        }
        if(path.length<Math.max(2,count*.2)){
          // Avoid a blind push-in on an ensemble if tracking is unreliable.
          if(mode==='group'&&existing&&!existing.subject&&cinematicDraft) composition.zooms.splice(composition.zooms.indexOf(existing),1);
          continue;
        }
        const move={start,end,transition:Math.min(550,Math.floor((end-start)/3)),scale:mode==='group'?1.08:1.5,x:.5,y:.5,follow:false,cinematic:true as const,subject:path};
        if(existing) Object.assign(existing,move);else composition.zooms.push(move);
        tracked++;
      }
    }finally{video.removeAttribute('src');video.load();}

  }
  return tracked;
}
