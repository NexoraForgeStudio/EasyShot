import {motionPositions,reviewPositions} from './shared/studio-contest';
import {aestheticScore} from './shared/studio-aesthetic';
import { takeScore,coverage,shotBudget,recoverPlaces } from './shared/studio-shots';
import { t } from './shared/messages';
import { reviewDraft } from './shared/studio-review';
import type { RecordingProject, RecordingTimeline, StudioShot } from './shared/model';

async function sample(id:string,timeline:RecordingTimeline,limit:number,preview=false,events=false) {
  const video=document.createElement('video'), canvas=document.createElement('canvas');
  video.crossOrigin='anonymous';video.muted=true;
  const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
  const wait=(event:string,run:()=>void)=>new Promise<void>((resolve,reject)=>{
    const finish=()=>{clearTimeout(timer);video.removeEventListener(event,ok);video.removeEventListener('error',fail);};
    const ok=()=>{finish();resolve();},fail=()=>{finish();reject(Error('Frame unavailable'));};
    const timer=setTimeout(fail,10000);
    video.addEventListener(event,ok);video.addEventListener('error',fail);run();
  });
  const candidates:{strip?:string;refine?:{before:number[];lo:number;hi:number};thumbnail:number[];at:number;image:string;change:number;color:string;flat:boolean;light:number}[]=[];
  function sampleGrid(pixels:Uint8ClampedArray){
    const thumbnail:number[]=[];
    for(let y=0;y<12;y++) for(let x=0;x<20;x++){
      const j=4*(Math.floor((y+.5)*canvas.height/12)*canvas.width+Math.floor((x+.5)*canvas.width/20));
      thumbnail.push(pixels[j],pixels[j+1],pixels[j+2]);
    }
    return thumbnail;
  }
  let duration=0;
  try {
    await wait('loadeddata',()=>{video.src=preview?'easyshot-media://preview/'+id:'easyshot-media://recording/'+id+(timeline.source==='screen'?'/screen':'');});
    const scale=448/Math.max(video.videoWidth,video.videoHeight);
    canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
    duration=Math.round(video.duration*1000);
    const segments=preview?(limit===24?motionPositions(timeline):reviewPositions(timeline,limit>3)).map(p=>({start:Math.floor(duration*p),end:Math.floor(duration*p)+1})):timeline.segments;
    const total=segments.reduce((n,s)=>n+s.end-s.start,0);
    const feature=events&&!preview&&total>=900000;
    for(const s of segments){
      if(feature){
        // Rank real four-second takes instead of scoring the difference
        // between unrelated frames separated by tens of seconds.
        const span=s.end-s.start;
        const count=Math.max(1,Math.min(Math.floor(span/5000),Math.ceil(160*span/total)));
        for(let i=0;i<count;i++){
          const take=Math.min(4200,span/count);
          const at=Math.floor(s.start+(i+.5)*span/count-take/2);
          const samples=[];
          for(const phase of [.08,.5,.92]){
            await wait('seeked',()=>{video.currentTime=(at+take*phase)/1000;});
            ctx.drawImage(video,0,0,canvas.width,canvas.height);
            const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
            samples.push(sampleGrid(pixels));
          }
          const thumbnail=samples[2];
          candidates.push({at,thumbnail,change:takeScore(samples),color:'',flat:false,light:0,
            image:canvas.toDataURL('image/jpeg',.78).split(',')[1]});
        }
        continue;
      }
      const count=Math.max(1,Math.ceil((s.end-s.start)/Math.max(250,Math.min(1500,total/100),total/480)));
      let prior:{at:number;pixels:Uint8ClampedArray}|undefined;
      let previous:Uint8ClampedArray|undefined,histogram:Uint32Array|undefined;
      for(let i=0;i<count;i++){
        const at=Math.floor(s.start+(i+.5)*(s.end-s.start)/count);
        await wait('seeked',()=>{video.currentTime=at/1000;});
        ctx.drawImage(video,0,0,canvas.width,canvas.height);
        const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        let delta=0;
        if(previous) for(let j=0;j<pixels.length;j+=32) for(let c=0;c<3;c++) delta+=Math.abs(previous[j+c]-pixels[j+c]);
        const change=previous?delta*32/(pixels.length*3):255;
        const bins=new Uint32Array(64);
        for(let j=0;j<pixels.length;j+=32) bins[(pixels[j]>>6)*16+(pixels[j+1]>>6)*4+(pixels[j+2]>>6)]++;
        const shift=histogram?bins.reduce((sum,n,k)=>sum+Math.abs(n-histogram![k]),0)*16/pixels.length:1;
        previous=pixels;histogram=bins;
        if(i===0 || (change>10 && (shift>.16||change>50)) || at-(candidates.at(-1)?.at??0)>Math.max(4000,total/(limit*2)))
        {
          // Supply a measured dominant hue when a model describes a flat frame generically.
          const votes=[0,0,0];let light=0,flat=true;
          for(let j=0;j<pixels.length;j+=32){
            if(flat&&Math.max(Math.abs(pixels[j]-pixels[0]),Math.abs(pixels[j+1]-pixels[1]),Math.abs(pixels[j+2]-pixels[2]))>8) flat=false;
            light+=pixels[j]*.2126+pixels[j+1]*.7152+pixels[j+2]*.0722;
            for(let c=0;c<3;c++) if(pixels[j+c]>Math.max(pixels[j+(c+1)%3],pixels[j+(c+2)%3])+70) votes[c]++;
          }
          const color=[t('红色'),t('绿色'),t('蓝色')][votes.findIndex(n=>n>pixels.length/32*.6)]??'';
          const thumbnail=sampleGrid(pixels);
          const refine=!preview&&prior&&change>32&&at-prior.at>450?
            {before:sampleGrid(prior.pixels),lo:prior.at,hi:at}:undefined;
          candidates.push({refine,thumbnail,flat,light:light/Math.ceil(pixels.length/32),color,at:Math.floor(s.start+i*(s.end-s.start)/count),image:canvas.toDataURL('image/jpeg',.78).split(',')[1],change});
        }
        prior={at,pixels};
      }
    }
    const frames=coverage(candidates,limit);
    for(const frame of frames){
      if(!frame.refine) continue;
      // Narrow the cut to the first confirmed sample on the new side. The
      // interval start can precede the image sent to the model by seconds.
      let {lo,hi,before}=frame.refine;
      for(let n=0;n<9&&hi-lo>20;n++){
        const mid=Math.floor((lo+hi)/2);
        await wait('seeked',()=>{video.currentTime=mid/1000;});
        ctx.drawImage(video,0,0,canvas.width,canvas.height);
        const probe=sampleGrid(ctx.getImageData(0,0,canvas.width,canvas.height).data);
        const distance=(ref:number[])=>probe.reduce((sum,v,j)=>sum+Math.abs(v-ref[j]),0);
        if(distance(frame.thumbnail)<distance(before)) hi=mid;
        else lo=mid;
      }
      frame.at=hi;
      delete frame.refine;
    }
    // Keep the editor thumbnail intact. Only the local event index receives
    // the ordered strip, bounded by the retained clip and next selected shot.
    if(events){
      const strip=document.createElement('canvas');
      const scale=288/Math.max(canvas.width,canvas.height);
      const w=Math.max(1,Math.round(canvas.width*scale)),h=Math.max(1,Math.round(canvas.height*scale));
      strip.width=w*3+4;strip.height=h;
      const painter=strip.getContext('2d')!;
      for(const [i,frame] of frames.entries()){
        const clip=segments.find(s=>s.start<=frame.at&&frame.at<s.end);
        if(!clip) throw Error('Sample outside the retained footage');
        const stop=Math.min(clip.end,frames[i+1]?.at??duration,frame.at+(feature?4200:3000));
        for(let k=0;k<3;k++){
          const at=frame.at+Math.floor((stop-frame.at)*(feature?[.08,.5,.92][k]:(k+.5)/3));
          await wait('seeked',()=>{video.currentTime=at/1000;});
          painter.drawImage(video,k*(w+2),0,w,h);
        }
        for(const quality of [.82,.60,.38]){
          const data=strip.toDataURL('image/jpeg',quality).split(',')[1];
          if(data.length<=250000){frame.strip=data;break;}
        }
        if(!frame.strip) throw Error('Event strip exceeds local image limit');
      }
    }
    return {frames,duration};
  } finally {video.removeAttribute('src');video.load();}
}

export async function inspectShots(project:RecordingProject,timeline:RecordingTimeline,model:string,intent:string){
  const sources=project.sources??[{id:project.id,durationMs:project.durationMs,role:timeline.source}];
  const frames=[];
  let offset=0;
  for(const member of sources){
    const segments=timeline.segments.map(s=>({start:Math.max(0,s.start-offset),end:Math.min(member.durationMs,s.end-offset)}))
      .filter(s=>s.end-s.start>=100);
    if(segments.length){
      const {frames:samples}=await sample(member.id,{...timeline,source:member.role==='screen'?'screen':'master',segments},Math.max(1,Math.floor(shotBudget(project.durationMs)/sources.length)),false,intent.startsWith('Events.'));
      for(const f of samples) frames.push({...f,at:f.at+offset});
    }
    offset+=member.durationMs;
  }
  const shots:StudioShot[]=[];
  for(let i=0;i<frames.length;i+=6){
    const batch=frames.slice(i,i+6);
    const result=await window.easyshot.studioVision(model,batch.map(f=>f.strip??f.image),intent);
    if(!result.ok) throw Error(result.error);
    batch.forEach((f,j)=>shots.push({ ...result.value[j],thumbnail:f.thumbnail,exactStart:!!f.strip,label:(f.color+' '+result.value[j].label).trim().slice(0,80),at:f.at,image:'data:image/jpeg;base64,'+f.image}));
  }
  for(const shot of shots) if(shot.critique) shot.quality=aestheticScore(shot.critique,shot.thumbnail??[]);
  if(intent.startsWith('Visual search.')) recoverPlaces(intent.split('Query: ').at(-1)!,frames,shots);
  return shots;
}



// Some local vision backends consume only the first few attachments.
// Keep the entire edit in one ordered contact sheet for long story reviews.
async function storyboard(images:string[]){
  if(images.length<=3) return images;
  const canvas=document.createElement('canvas');
  const columns=3;
  const ctx=canvas.getContext('2d')!;
  for(const [i,data] of images.entries()){
    const image=new Image();
    image.src='data:image/jpeg;base64,'+data;
    await image.decode();
    const scale=240/Math.max(image.width,image.height);
    const width=Math.round(image.width*scale),height=Math.round(image.height*scale);
    if(!i){
      canvas.width=columns*(width+2);
      canvas.height=Math.ceil(images.length/columns)*(height+2);
    }
    ctx.drawImage(image,(i%columns)*(width+2),Math.floor(i/columns)*(height+2),width,height);
  }
  for(const quality of [.85,.67,.45,.25]){
    const jpeg=canvas.toDataURL('image/jpeg',quality).split(',')[1];
    if(jpeg.length<=250000) return [jpeg];
  }
  throw Error('Storyboard exceeds local image limit');
}

export async function reviewFilm(project:RecordingProject,draft:RecordingTimeline,model:string,brief:string,check:(t:RecordingTimeline)=>RecordingTimeline){
  async function inspect(value:RecordingTimeline){
    const token=await window.easyshot.previewRecordingTimeline(project.id,value,project.revision);
    if(!token.ok) throw Error(token.error);
    const read=async()=>{
      const {auditFrames}=await import('./studio-frame-audit');
      const scan=await auditFrames(token.value);
      const rendered=await sample(token.value,value,brief.startsWith('Story review.')&&value.segments.length<=8&&motionPositions(value).length?24:3,true);
      return {rendered,scan};
    };
    const {rendered,scan}=await read().finally(async()=>{
      const release=await window.easyshot.releaseRecordingPreview(token.value);
      if(!release.ok) throw Error(release.error);
    });
    const request=brief.startsWith('Story review.')&&rendered.frames.length>=9
      ?brief.replace('Story review. aesthetic ','Story review. temporal '+rendered.frames.length/3+' '):brief;
    const sheets=await storyboard(rendered.frames.map(f=>f.image));
    const verdict=await window.easyshot.studioReview(model,sheets,request);
    if(!verdict.ok) throw Error(verdict.error);
    // Scope text warnings to visible editor layers. Burned-in source text is not verified.
    const issue=verdict.value.issue==='unreadable'&&!value.texts?.some(layer=>rendered.frames.some(f=>!f.flat&&f.at>=layer.start&&f.at<layer.end))
      ?'clear':verdict.value.issue;
    const result=reviewDraft(value,project.video.height,scan.duration,rendered.frames.map(f=>f.light),issue);
    if(scan.blackCount) result.warnings.push(t('疑似黑帧')+' '+scan.black.toFixed(2)+'s × '+scan.blackCount);
    if(scan.freeze>=0) result.warnings.push(t('疑似静帧')+' '+scan.freeze.toFixed(1)+'s');
    if(scan.gaps) result.warnings.push(t('时间戳跳变')+' × '+scan.gaps);
    if(scan.drift!==null&&scan.drift>80) result.warnings.push(t('音画偏差'));
    return {...result,issue,scan,art:verdict.value,sheet:sheets.length===1?sheets[0]:undefined};
  }
  let report=await inspect(draft);
  const labels=[t('审片')];
  if(report.fixes.length){
    const revised=check(report.next);
    const second=await inspect(revised);
    if(second.warnings.length<=report.warnings.length&&!(report.issue==='clear'&&second.issue!=='clear')){
      draft=revised;labels.push(t('已复检')+' · '+report.fixes.join('、'));report=second;
    }else labels.push(t('已保留原方案'));
  }
  const issue={clear:'✓',dark:t('画面偏暗'),bright:t('画面偏亮'),cropped:t('主体可能被裁切'),unreadable:t('文字可能不清晰'),offBrief:t('请核对镜头内容')};
  labels.push(report.scan.frames+' '+t('帧'));
  if(report.scan.drift!==null) labels.push('A/V Δ '+report.scan.drift+'ms');
  labels.push(...report.warnings);
  if(report.issue!=='clear') labels.push('⚠ '+issue[report.issue]);
  else if(!report.warnings.length) labels.push('✓');
  if(report.art.composition&&report.art.coherence){
    labels.push(t('构图')+' '+report.art.composition+'/5 · '+t('连贯性')+' '+report.art.coherence+'/5');
    if(report.art.storytelling) labels.push(t('叙事')+' '+report.art.storytelling+'/5');
    if(report.art.note&&report.art.issue===report.issue) labels.push(report.art.note.length>60?report.art.note.slice(0,59)+'…':report.art.note);
  }
  const assessment={storytelling:report.art.storytelling,composition:report.art.composition??0,coherence:report.art.coherence??0,
    issue:report.issue,warnings:report.warnings.length,black:report.scan.blackCount,
    freeze:report.scan.freeze>=0,gaps:report.scan.gaps,drift:report.scan.drift??0};
  return {draft,labels,assessment,sheet:report.sheet};
}
