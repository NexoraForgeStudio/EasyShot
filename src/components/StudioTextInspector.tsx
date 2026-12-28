import { useEffect, useState } from 'react';
import { TextAlignCenter, TextAlignLeft, TextAlignRight, TextB, TextItalic, Trash } from '@phosphor-icons/react';
import type { RecordingTextLayer } from '../shared/model';
import { MAX_RECORDING_TEXT_CHARS, RECORDING_TEXT_ALIGNS, RECORDING_TEXT_FONTS, isSpeechCaption, recordingTextFontStack, recordingTextPlacement } from '../shared/recording-text';
import { t } from '../shared/messages';

type Props = {
  layer:RecordingTextLayer;
  disabled:boolean;
  change(patch:Partial<RecordingTextLayer>):void;
  remove():void;
  begin():void;
  end(cancel:boolean):void;
};

const fontNames = {sans:'无衬线', serif:'衬线', mono:'等宽', kai:'楷体', rounded:'圆体'} as const;
const placements = [['左上','上方居中','右上'],['左侧居中','正中','右侧居中'],['左下','下方居中','右下']];
const alignments = [TextAlignLeft,TextAlignCenter,TextAlignRight];

function NumberField({label,value,min,max,unit,update}:{label:string;value:number;min:number;max:number;unit:string;update(n:number):void}) {
  const [draft,setDraft]=useState<string>();
  return <label className="caption-number">
    <input type="number" min={min} max={max} step={1} aria-label={label} value={draft ?? value}
      onChange={e=>{
        setDraft(e.target.value);
        if (e.target.validity.valid && e.target.value !== '') update(e.target.valueAsNumber);
      }} onKeyDown={e=>{if(e.key==='Enter') e.currentTarget.blur();}} onBlur={()=>setDraft(undefined)}/>
    <span>{unit}</span>
  </label>;
}

export function StudioTextInspector({layer:l,disabled,change,remove,begin,end}:Props) {
  const [text,setText]=useState(l.text);
  useEffect(()=>setText(l.text),[l.text]);
  const [border,setBorder]=useState(l.outline ?? {color:'#000000',width:Math.max(1,Math.min(6,Math.round(l.size/18)))});
  const [background,setBackground]=useState(l.background ?? '#000000');
  const color=(label:string,value:string,update:(color:string)=>void)=>
    <input aria-label={label} title={label} type="color" value={value} onChange={e=>update(e.target.value)}/>;
  const slider=(label:string,value:number,min:number,max:number,unit:string,update:(n:number)=>void)=>
    <div className="caption-row caption-slider">
      <span>{label}</span>
      <input type="range" aria-label={label} min={min} max={max} value={value} onChange={e=>update(e.target.valueAsNumber)}
        onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);begin();}}
        onLostPointerCapture={()=>end(false)} onPointerCancel={()=>end(true)}/>
      <output>{value}{unit}</output>
    </div>;
  return <fieldset className="studio-text-form" aria-label={t('文字属性')} disabled={disabled}>
    <section>
      <div className="caption-row">
        <strong>{t(isSpeechCaption(l)?'字幕':'文字')}</strong>
        <button type="button" className="caption-delete" title={t('删除文字')} aria-label={t('删除文字')} onClick={remove}><Trash size={16}/></button>
      </div>
      <textarea aria-label={t('文字内容')} maxLength={MAX_RECORDING_TEXT_CHARS} rows={2} value={text}
        onChange={e=>{
          const value=e.target.value;
          setText(value);
          if(value.trim() && !(e.nativeEvent as InputEvent).isComposing) change({text:value});
        }}
        onCompositionEnd={e=>{if(e.currentTarget.value.trim()) change({text:e.currentTarget.value});}}
        onBlur={()=>setText(l.text)}/>
    </section>
    <section>
      <div className="caption-row">
        <select aria-label={t('图层字体')} value={l.font} onChange={e=>change({font:e.target.value as RecordingTextLayer['font']})}>
          {RECORDING_TEXT_FONTS.map(font=><option key={font} value={font} style={{fontFamily:recordingTextFontStack(font)}}>{t(fontNames[font])}</option>)}
        </select>
        <NumberField label={t('图层字号')} value={l.size} unit="px" min={8} max={512} update={size=>change({size})}/>
      </div>
      <div className="caption-row caption-format">
        <button title={t('图层粗体')} aria-label={t('图层粗体')} aria-pressed={l.weight==='bold'} onClick={()=>change({weight:l.weight==='bold'?'regular':'bold'})}><TextB/></button>
        <button title={t('图层斜体')} aria-label={t('图层斜体')} aria-pressed={l.italic} onClick={()=>change({italic:!l.italic})}><TextItalic/></button>
        <i/>
        {RECORDING_TEXT_ALIGNS.map((align,i)=>{
          const Icon=alignments[i],label=t(['左对齐','居中对齐','右对齐'][i]);
          return <button key={align} aria-pressed={l.align===align} title={label} aria-label={label} onClick={()=>change({align})}><Icon/></button>;
        })}
      </div>
      <div className="caption-row"><span>{t('文字颜色')}</span>
        <div className="caption-palette">
          {['#ffffff','#18181b','#ffdb61','#ff8185','#7ae2ce'].map(value=><button key={value} title={value} aria-label={value}
            style={{backgroundColor:value}} aria-pressed={l.color===value} onClick={()=>change({color:value})}/>)}
          {color(t('图层文字颜色'),l.color,color=>change({color}))}
        </div>
      </div>
      {slider(t('文字不透明度'),l.opacity,1,100,'%',opacity=>change({opacity}))}
    </section>
    <section>
      <div className="caption-row">
        <label><input type="checkbox" checked={!!l.outline} onChange={e=>{
          if(l.outline) setBorder(l.outline);
          change({outline:e.target.checked ? border : undefined});
        }}/>{t('描边')}</label>
        {l.outline && color(t('描边颜色'),l.outline.color,color=>change({outline:{...l.outline!,color}}))}
      </div>
      {l.outline && slider(t('描边宽度'),l.outline.width,1,24,'px',width=>change({outline:{...l.outline!,width}}))}
      <div className="caption-row">
        <label><input type="checkbox" aria-label={t('显示文字背景')} checked={!!l.background} onChange={e=>{
          if(l.background) setBackground(l.background);
          change({background:e.target.checked ? background : undefined});
        }}/>{t('文字背景')}</label>
        {l.background && color(t('文字背景色'),l.background,value=>change({background:value}))}
      </div>
      {l.background && slider(t('背景不透明度'),l.backgroundOpacity ?? 100,0,100,'%',backgroundOpacity=>change({backgroundOpacity}))}
    </section>
    <section>
      <strong>{t('文字位置')}</strong>
      <div className="caption-row">
        <div className="caption-grid">
          {(['top','middle','bottom'] as const).map((vertical,row)=>RECORDING_TEXT_ALIGNS.map((align,col)=>{
            const placement=recordingTextPlacement(align,vertical),label=t(placements[row][col]);
            return <button key={label} aria-label={label} title={label}
              aria-pressed={l.x===placement.x && l.y===placement.y && l.align===align} onClick={()=>change(placement)}><i/></button>;
          }))}
        </div>
        <div className="caption-coords">
          {(['x','y'] as const).map(axis=><div key={axis}>{axis.toUpperCase()}
            <NumberField label={t(axis==='x'?'位置 X':'位置 Y')} value={Math.round(l[axis]*100)} min={0} max={100} unit="%" update={n=>change({[axis]:n/100})}/>
          </div>)}
        </div>
      </div>
    </section>
  </fieldset>;
}
