import { Input,MP4,UrlSource,VideoSampleSink,EncodedPacketSink } from 'mediabunny';

class Clock {
  start=Infinity;
  end=-Infinity;
  gaps=0;
  count=0;
  add(timestamp:number,duration:number){
    if(this.count&&Math.abs(timestamp-this.end)>.045) this.gaps++;
    this.count++;
    this.start=Math.min(this.start,timestamp);
    this.end=timestamp+duration;
  }
}

export async function auditFrames(token:string){
  const input=new Input({source:new UrlSource('easyshot-media://preview/'+token,{getRetryDelay:()=>null}),formats:[MP4]});
  try{
    const track=await input.getPrimaryVideoTrack(),sound=await input.getPrimaryAudioTrack();
    if(!track) throw Error('No preview video');
    const video=new Clock(),audio=new Clock(),canvas=new OffscreenCanvas(64,36);
    const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
    let previous:Uint8ClampedArray|undefined,still=0,freeze=-1,black=-1,blackCount=0;
    for await(const frame of new VideoSampleSink(track).samples()){
      try{
        video.add(frame.timestamp,frame.duration);
        frame.draw(ctx,0,0,64,36);
        const data=ctx.getImageData(0,0,64,36).data;
        let diff=0,lit=0;
        for(let i=0;i<data.length;i+=4){
          if(data[i]+data[i+1]+data[i+2]>27) lit++;
          if(previous) diff+=Math.abs(data[i]-previous[i])+Math.abs(data[i+1]-previous[i+1])+Math.abs(data[i+2]-previous[i+2]);
        }
        if(previous&&diff<64*36*.25) still+=frame.duration;
        else still=0;
        if(still>=2&&freeze<0) freeze=Math.max(0,frame.timestamp-still);
        if(lit<6&&frame.timestamp>.1){
          if(black<0) black=frame.timestamp;
          blackCount++;
        }
        previous=data;
      }finally{frame.close();}
    }
    if(!video.count) throw Error('Preview decoding failed');
    if(sound){
      for await(const p of new EncodedPacketSink(sound).packets(undefined,undefined,{metadataOnly:true})) audio.add(p.timestamp,p.duration);
      if(!audio.count) throw Error('Empty audio track');
    }
    const drift=audio.count?Math.round(1000*Math.max(Math.abs(audio.start-video.start),Math.abs(audio.end-video.end))):null;
    return {frames:video.count,drift,gaps:video.gaps+audio.gaps,freeze,black,blackCount,duration:Math.round(video.end*1000)};
  }finally{input.dispose();}
}
