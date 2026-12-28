import { ArrowBendDownRight, CheckCircle, Heart, Lightbulb, Lightning, Star, MusicNotesPlus } from '@phosphor-icons/react';
import type { RecordingTimeline,RecordingElementLayer } from '../shared/model';
import { defaultRecordingComposition } from '../shared/recording-composition';
import { defaultRecordingTextLayer } from '../shared/recording-text';
import { timelineDuration } from '../shared/recording-timeline';
import { t } from '../shared/messages';

const palettes=[['#0c2846','#438ba9'],['#2d184b','#f698a0'],['#ffe0a8','#f48053'],['#b4eff0','#37746e'],['#e2e7f2','#a3add4'],['#121318','#484b56']];
const stickers=[ArrowBendDownRight,CheckCircle,Heart,Lightbulb,Lightning,Star];

export function StudioAssets({size,timeline,head,apply,select,run,audio}:{
  size:{width:number;height:number};timeline:RecordingTimeline;head:number;apply:(value:RecordingTimeline)=>void;
  select:(id:string)=>void;run:(fn:()=>void|Promise<void>)=>Promise<void>;audio:()=>void;
}){
  const duration=timelineDuration(timeline),start=Math.max(0,Math.min(duration-100,Math.round(head))),end=Math.min(duration,start+2500);
  async function insert(svg:SVGSVGElement,index:number){
    const copy=svg.cloneNode(true) as SVGSVGElement;
    copy.setAttribute('width','256');copy.setAttribute('height','256');
    const image=new Image();
    image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(copy));
    await image.decode();
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=256;
    canvas.getContext('2d')!.drawImage(image,0,0);
    const layer:RecordingElementLayer={kind:'image',id:crypto.randomUUID(),start,end,x:.5,y:.5,width:.2,height:.2,rotation:0,opacity:100,color:'#ffffff',
      image:{dataUrl:canvas.toDataURL(),name:'Phosphor '+(index+1),width:256,height:256}};
    apply({...timeline,elements:[...timeline.elements??[],layer]});select(layer.id);
  }
  return <section className="studio-assets">
    <strong>{t('背景')}</strong>
    <article>{palettes.map(([color,colorEnd],i)=><button key={color} aria-label={t('背景')+' '+(i+1)} style={{background:'linear-gradient(130deg,'+color+','+colorEnd+')'}}
      onClick={()=>run(()=>{
        const c=timeline.composition??defaultRecordingComposition(size);
        apply({...timeline,composition:{...c,enabled:true,frame:{...c.frame,background:'gradient',color,colorEnd,image:undefined,wallpaper:undefined,blur:undefined}}});
      })}/>)}</article>
    <strong>{t('贴纸')}</strong>
    <article>{stickers.map((Icon,i)=><button key={i} aria-label={t('贴纸')+' '+(i+1)}
      onClick={e=>{const svg=e.currentTarget.querySelector('svg')!;void run(()=>insert(svg,i));}}>
      <Icon size={26} weight="fill" color={['#4996ff','#22b890','#f35471','#f8b12e','#9976ef','#ffac37'][i]}/></button>)}</article>
    <strong>{t('字体')}</strong>
    <article>{(['sans','serif','mono'] as const).map(font=><button key={font} title={font} aria-label={font} style={{fontFamily:font==='mono'?'monospace':font==='sans'?'sans-serif':'serif'}}
      onClick={()=>run(()=>apply({...timeline,texts:[...timeline.texts??[],{...defaultRecordingTextLayer(crypto.randomUUID(),duration),font,start,end}]}))}>Aa</button>)}</article>
    <button onClick={audio}><MusicNotesPlus/>{t('音频')}</button>
  </section>;
}
