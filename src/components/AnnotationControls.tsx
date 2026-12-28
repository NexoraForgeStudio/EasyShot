import { useEffect, useRef, useState, useCallback } from 'react';
import { CaretDown, ArrowClockwise, ArrowCounterClockwise, ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from '@phosphor-icons/react';
import type { Annotation, ArrowStyle, LineStyle, Rect, RedactionMode, TextVisual } from '../shared/model';
import type { AnnotationOrder, AnnotationProperties } from '../shared/annotations';
import { annotationFontSize, defaultSpotlightOpacity } from '../shared/annotations';
import { ColorControl } from './ColorControl';
import { parseTextVisual, textVisuals } from '../shared/text-style';
import { createPixelSeed } from '../shared/redaction';
import { t } from '../shared/messages';
import { InfoTip } from './InfoTip';

export function TextVisualField({ value, disabled, selected = false, change, compact = false }: {
  value: TextVisual; disabled: boolean; selected?: boolean; change: (visual: TextVisual) => void; compact?: boolean;
}) {
  return <label className="object-field text-visual-field">{compact ? null : t('文字视觉样式')}<select aria-label={selected ? t('对象文字视觉样式') : t('新文字视觉样式')} value={value} disabled={disabled}
    onChange={event => change(parseTextVisual(event.target.value))}>
    {textVisuals.map(item => <option key={item.value} value={item.value}>{t(item.label)}</option>)}
  </select></label>;
}

export function ArrowStyleField({ value, disabled, object = false, change, compact = false }: {
  value: ArrowStyle; disabled: boolean; object?: boolean; change: (style: ArrowStyle) => void; compact?: boolean;
}) {
  const styles = [
    ['solid', t('实心单向（默认）')], ['open', t('开口单向')],
    ['double', t('实心双向')], ['curve', t('可编辑曲线')],
  ] as const;
  return <div className="arrow-choices" role="group" aria-label={t('箭头样式')}>
    {compact && styles.map(([style, label]) => <button type="button" key={style} title={label} aria-label={label}
      aria-pressed={value === style} disabled={disabled} onClick={() => change(style)}>
      <svg width="24" height="18" viewBox="0 0 24 18" aria-hidden="true">
        <path d={style === 'curve' ? 'M2 15 Q6 3 18 6' : 'M2 9 H20'} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        {style === 'open' ? <path d="M16 4 L22 9 L16 14" fill="none" stroke="currentColor" strokeWidth="1.8" />
          : <path fill="currentColor" d={style === 'curve' ? 'M15 1 L23 7 L14 10Z' : 'M15 4 L23 9 L15 14Z'} />}
        {style === 'double' && <path fill="currentColor" d="M9 4 L1 9 L9 14Z" />}
      </svg>
    </button>)}
    <label className="arrow-menu" title={t('箭头样式')}>{compact ? <CaretDown size={13} /> : t('箭头样式')}
      <select aria-label={object ? t('对象箭头样式') : t('新箭头样式')} value={value} disabled={disabled}
        onChange={event => change(event.target.value as ArrowStyle)}>
        {styles.map(([style, label]) => <option key={style} value={style}>{label}</option>)}
      </select>
    </label>
  </div>;
}

export function CornerRadiusField({ value, disabled, change }: { value: number; disabled: boolean; change: (value: number) => void }) {
  return <label className="compact-property-group corner-radius-field">
    <span className="compact-property-label">{t('圆角')}</span>
    <input aria-label={t('对象圆角')} type="range" min={0} max={64} step={1} value={value} disabled={disabled}
      onChange={event => change(event.target.valueAsNumber)} />
    <span className="compact-property-value">{value}</span>
  </label>;
}

export function LineStyleSelector({ value, disabled, change }: { value: LineStyle; disabled: boolean; change: (value: LineStyle) => void }) {
  return <div className="compact-property-group line-style-field" role="group" aria-label={t('线型')}>
    <span className="compact-property-label">{t('线型')}</span>
    {(['solid', 'dashed', 'dotted'] as const).map(style => <button key={style} type="button" aria-label={t(style === 'solid' ? '实线' : style === 'dashed' ? '虚线' : '点线')}
      aria-pressed={value === style} title={t(style === 'solid' ? '实线' : style === 'dashed' ? '虚线' : '点线')} disabled={disabled} onClick={() => change(style)}>
      <span className={`line-style-sample line-style-${style}`} aria-hidden="true" />
    </button>)}
  </div>;
}

export function SpotlightFields({ value, disabled, apply }: { value?: number; disabled: boolean; apply: (opacity: number) => void }) {
  const [percent, setPercent] = useState((value ?? defaultSpotlightOpacity) * 100);
  const applyTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => { setPercent((value ?? defaultSpotlightOpacity) * 100); }, [value]);
  const applyDebounced = useCallback((pct: number) => {
    clearTimeout(applyTimeoutRef.current);
    applyTimeoutRef.current = setTimeout(() => apply(pct / 100), 16);
  }, [apply]);
  return <section className="object-controls" aria-label={t('统一聚光设置')}>
    <h2>{t('统一聚光设置')}<InfoTip label={t('聚光说明')}>{t('聚光不是打码，暗处仍保留内容。敏感信息请使用实心遮盖。')}</InfoTip></h2>
    <div className="object-size-field">
      <div className="object-size-label"><span>{t('区域外压暗程度')}</span><span>{Math.round(percent)} %</span></div>
      <input aria-label={t('区域外压暗程度')} type="range" min={5} max={95} step={1} value={percent} disabled={disabled}
        onChange={event => { setPercent(event.target.valueAsNumber); applyDebounced(event.target.valueAsNumber); }} />
    </div>
  </section>;
}

export function RedactionFields({ mode, strength, disabled, object = false, setMode, setStrength, pixelSeed, reshuffle }: {
  mode: RedactionMode; strength: number; disabled: boolean; object?: boolean;
  setMode: (value: RedactionMode) => void; setStrength: (value: number) => void;
  pixelSeed?: number; reshuffle?: () => void;
}) {
  const blurModes = [
    { id: 'pixelate', label: '像素化' },
    { id: 'blur', label: '高斯模糊' },
    { id: 'box-blur', label: '均值模糊' },
    { id: 'random-pixelate', label: '随机像素化' },
  ] as const;
  const solid = mode === 'opaque';
  return <div className="redaction-fields">
    <div className="blur-type-field">
      <span className="compact-property-label">{t('模糊类型')}{object && <InfoTip label={t('打码隐私说明')}>
        {t('只有实心遮盖会永久替换像素；模糊和像素化可能保留可推断的信息，不等同于实心遮盖，敏感内容请使用实心遮盖。')}
        {mode === 'box-blur' && <>{t('强度为方形邻域半径（1–64 px），图像边缘重复边界像素。均值模糊不保证可靠去敏。')}{object ? t('修改立即生效，可撤销。') : t('仅影响之后绘制的新对象。')}</>}
        {mode === 'random-pixelate' && <>{t('随机种子 {seed}。', { seed: pixelSeed === undefined ? t('每个新对象独立生成') : String(pixelSeed) })}{object ? t('重新随机与强度修改立即生效，可撤销。') : t('拖动期间保持稳定；选中已有对象可重新随机。')}{t('随机化只改变取样图案，不保证可靠去敏。')}</>}
        {object && <>{t('移动、删除、旋转、缩放或修改打码都会重新渲染，可能显露原图；导出前请确认隐私范围。')}</>}
        {object && <>{t('实心遮盖固定最后绘制；导出时请用 PNG，项目保留原图。')}</>}
      </InfoTip>}</span>
      <div className="blur-type-options" role="group" aria-label={t('模糊类型')}>
        {blurModes.map(item => <button key={item.id} type="button" aria-label={t(item.label)} title={t(item.label)} aria-pressed={mode === item.id} disabled={disabled} onClick={() => setMode(item.id)}>
          <span className={`redaction-mode-icon redaction-mode-icon-${item.id}`} aria-hidden="true" />
        </button>)}
      </div>
      <button type="button" className="redaction-solid-toggle" aria-pressed={solid} disabled={disabled} onClick={() => setMode('opaque')}>{t('实心遮盖')}</button>
      <select className="compact-accessible-text" aria-label={object ? t('对象打码类型') : t('打码类型')} value={mode} disabled={disabled} onChange={event => setMode(event.target.value as RedactionMode)}>
      <option value="opaque">{t('实心遮盖（默认）')}</option><option value="blur">{t('高斯模糊')}</option><option value="box-blur">{t('均值模糊')}</option><option value="pixelate">{t('像素化')}</option>
      <option value="random-pixelate">{t('随机像素化')}</option>
      </select>
    </div>
    {solid
      ? <span className="redaction-solid-note">{t('实心 · 无参数')}</span>
      : <div className="redaction-size-field">
          <span className="compact-property-label">{t('大小')}</span>
          <span className="redaction-size-icon" aria-hidden="true">⤢</span>
          <input aria-label={t('模糊大小滑块')} type="range" min={1} max={64} step={1} value={strength} disabled={disabled} onChange={event => setStrength(event.target.valueAsNumber)} />
          <input className="redaction-size-number" aria-label={object ? t('对象打码强度') : t('打码强度')} type="number" min={1} max={64} step={1} value={Number.isNaN(strength) ? '' : strength} disabled={disabled} onChange={event => setStrength(event.target.valueAsNumber)} />
        </div>}
    {mode === 'random-pixelate' && reshuffle && <button className="button secondary full" disabled={disabled} onClick={reshuffle}>{t('重新随机')}</button>}
  </div>;
}

// The style half of the object panel: it sits in the always-visible strip above the image.
export function AnnotationStyleControls({ annotation, disabled, apply, applyArrowStyle, compact = false }: {
  annotation: Annotation; disabled: boolean;
  apply: (properties: AnnotationProperties) => void;
  applyArrowStyle: (style: ArrowStyle) => void;
  compact?: boolean;
}) {
  const [strokeSize, setStrokeSize] = useState(annotation.type === 'text' ? annotationFontSize(annotation.stroke) : annotation.stroke);
  const [opacityPct, setOpacityPct] = useState(Math.round((annotation.opacity ?? 0.35) * 100));
  const [counter, setCounter] = useState(annotation.counter ?? 1);
  const [cornerRadius, setCornerRadius] = useState(annotation.cornerRadius ?? 0);
  const [lineStyle, setLineStyle] = useState<LineStyle>(annotation.lineStyle ?? 'solid');
  const applyTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => { setStrokeSize(annotation.type === 'text' ? annotationFontSize(annotation.stroke) : annotation.stroke); }, [annotation.id, annotation.stroke, annotation.type]);
  useEffect(() => { setOpacityPct(Math.round((annotation.opacity ?? 0.35) * 100)); }, [annotation.id, annotation.opacity]);
  useEffect(() => { setCounter(annotation.counter ?? 1); }, [annotation.id, annotation.counter]);
  useEffect(() => { setCornerRadius(annotation.cornerRadius ?? 0); }, [annotation.id, annotation.cornerRadius]);
  useEffect(() => { setLineStyle(annotation.lineStyle ?? 'solid'); }, [annotation.id, annotation.lineStyle]);

  // Debounced apply: batches to ~60fps for smooth canvas preview during slider drag
  function debouncedApply(props: AnnotationProperties, delay = 16) {
    clearTimeout(applyTimeoutRef.current);
    applyTimeoutRef.current = setTimeout(() => apply(props), delay);
  }

  return <>
    <ColorControl compact={compact} key={annotation.id} scope={annotation} label={t('对象颜色')} value={annotation.color} disabled={disabled}
      change={color => apply({ color })} />
    <span className="compact-style-divider" aria-hidden="true" />

    {annotation.type === 'highlight'
      ? <div className="object-size-field">
          <div className="object-size-label"><span>{t('不透明度')}</span><span>{opacityPct} %</span></div>
          <input aria-label={t('对象不透明度')} type="range" min={5} max={80} step={1} value={opacityPct} disabled={disabled}
            onChange={event => { setOpacityPct(event.target.valueAsNumber); debouncedApply({ opacity: event.target.valueAsNumber / 100 }); }} />
        </div>
      : annotation.type === 'counter'
        ? <label className="object-field">{t('计数编号')}<input aria-label={t('对象计数编号')} type="number" min={1} max={999} step={1} value={Number.isNaN(counter) ? '' : counter} disabled={disabled}
            onChange={e => setCounter(e.target.valueAsNumber)}
            onBlur={() => !Number.isNaN(counter) && apply({ counter })}
            onKeyDown={e => e.key === 'Enter' && !Number.isNaN(counter) && apply({ counter })} /></label>
        : <div className="object-size-field">
            <div className="object-size-label">
              <span>{annotation.type === 'text' ? t('字号') : t('粗细')}</span>
              <div className="object-size-number">
                <input aria-label={annotation.type === 'text' ? t('对象文字大小（数字）') : t('对象线条粗细（数字）')}
                  type="number"
                  min={annotation.type === 'text' ? 16 : 1} max={annotation.type === 'text' ? 320 : 64} step={1}
                  value={Number.isNaN(strokeSize) ? '' : strokeSize} disabled={disabled}
                  onChange={e => setStrokeSize(e.target.valueAsNumber)}
                  onBlur={() => !Number.isNaN(strokeSize) && apply(annotation.type === 'text' ? { fontSize: strokeSize } : { stroke: strokeSize })}
                  onKeyDown={e => e.key === 'Enter' && !Number.isNaN(strokeSize) && apply(annotation.type === 'text' ? { fontSize: strokeSize } : { stroke: strokeSize })} />
                <span>px</span>
              </div>
            </div>
            <input aria-label={annotation.type === 'text' ? t('对象文字大小（滑块）') : t('对象线条粗细（滑块）')}
              type="range"
              min={annotation.type === 'text' ? 16 : 1} max={annotation.type === 'text' ? 80 : 32}
              step={1} value={Math.min(annotation.type === 'text' ? 80 : 32, strokeSize)} disabled={disabled}
              onChange={event => {
                const v = event.target.valueAsNumber;
                setStrokeSize(v);
                debouncedApply(annotation.type === 'text' ? { fontSize: v } : { stroke: v });
              }} />
          </div>}

    {/* Arrow style — immediate */}
    {annotation.type === 'arrow' && <ArrowStyleField compact value={annotation.arrowStyle ?? 'solid'} disabled={disabled} object change={style => applyArrowStyle(style)} />}

    {annotation.type === 'rectangle' && <CornerRadiusField value={cornerRadius} disabled={disabled} change={value => {
      setCornerRadius(value);
      debouncedApply({ cornerRadius: value });
    }} />}

    {(annotation.type === 'rectangle' || annotation.type === 'line' || annotation.type === 'arrow' || annotation.type === 'ellipse') &&
      <LineStyleSelector value={lineStyle} disabled={disabled} change={value => {
        setLineStyle(value);
        apply({ lineStyle: value });
      }} />}

    {/* Text visual — immediate */}
    {annotation.type === 'text' && <TextVisualField compact value={annotation.textVisual ?? 'plain'} disabled={disabled} selected change={textVisual => apply({ textVisual })} />}
  </>;
}

export function AnnotationControls({ annotation, bounds, order, disabled, apply, resize, rotate, reorder, move, remove, orientation = 1 }: {
  annotation: Annotation; bounds: Rect; disabled: boolean;
  order: { index: number; count: number };
  apply: (properties: AnnotationProperties) => void;
  resize: (width: number, height: number) => void;
  rotate: (degrees: number) => void;
  reorder: (action: AnnotationOrder) => void;
  move: (dx: number, dy: number) => void;
  remove: () => void;
  orientation?: 1 | -1;
}) {
  // Local state only for controls that need buffering (text input, rotation, resize)
  const [text, setText] = useState(annotation.text ?? '');
  const [angle, setAngle] = useState(String(annotation.rotation ?? 0));
  const [width, setWidth] = useState(bounds.width), [height, setHeight] = useState(bounds.height);
  // Redact fields still use batched apply
  const [mode, setMode] = useState<RedactionMode>(annotation.redaction ?? 'opaque');
  const [strength, setStrength] = useState(annotation.strength ?? 12);
  const [pixelSeed, setPixelSeed] = useState(annotation.pixelSeed);

  const applyTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => { setText(annotation.text ?? ''); }, [annotation.id, annotation.text]);
  useEffect(() => { setAngle(String(annotation.rotation ?? 0)); }, [annotation.id, annotation.rotation]);
  useEffect(() => { setWidth(bounds.width); setHeight(bounds.height); }, [annotation.id, bounds.width, bounds.height]);
  useEffect(() => { setMode(annotation.redaction ?? 'opaque'); setStrength(annotation.strength ?? 12); setPixelSeed(annotation.pixelSeed); }, [annotation.id, annotation.redaction, annotation.strength, annotation.pixelSeed]);

  // Debounced apply: batches to ~60fps for smooth canvas preview during slider drag
  function debouncedApply(props: AnnotationProperties, delay = 16) {
    clearTimeout(applyTimeoutRef.current);
    applyTimeoutRef.current = setTimeout(() => apply(props), delay);
  }

  const path = annotation.type === 'arrow' || annotation.type === 'line' || annotation.type === 'freehand';
  const fixedLayer = annotation.type === 'redact' || annotation.type === 'spotlight';
  const dot = path && !bounds.width && !bounds.height;

  function applyRotation() {
    const deg = angle.trim() ? Number(angle) : NaN;
    if (!Number.isNaN(deg)) rotate(deg);
  }
  function applyResize() { resize(width, height); }

  return <section className="object-controls" aria-label={t('选中标注属性')}>
    {/* Text content — apply on blur */}
    {annotation.type === 'text' && <label className="text-field">{t('对象文字')}<textarea aria-label={t('对象文字')} value={text} maxLength={300} rows={3} disabled={disabled}
      onChange={e => setText(e.target.value)}
      onBlur={() => text !== annotation.text && apply({ text })} /></label>}

    {annotation.type === 'redact' && <>
      <RedactionFields mode={mode} strength={strength}
        setMode={m => {
          setMode(m);
          const seed = m === 'random-pixelate' && pixelSeed === undefined ? createPixelSeed() : pixelSeed;
          if (m === 'random-pixelate' && pixelSeed === undefined) setPixelSeed(seed);
          apply({ redaction: m, ...(m !== 'opaque' ? { strength } : {}), ...(m === 'random-pixelate' ? { pixelSeed: seed } : {}) });
        }}
        setStrength={s => {
          setStrength(s);
          // Patch only the strength: the timer fires after a later control may already have
          // committed, so a snapshot of the redaction and seed here would silently revert them.
          debouncedApply({ strength: s }, 300);
        }}
        pixelSeed={pixelSeed}
        reshuffle={() => {
          const seed = createPixelSeed(pixelSeed);
          setPixelSeed(seed);
          apply({ redaction: mode, ...(mode !== 'opaque' ? { strength } : {}), ...(mode === 'random-pixelate' ? { pixelSeed: seed } : {}) });
        }}
        disabled={disabled} object />
    </>}

    {annotation.type === 'spotlight' && <p className="tip-row">{t('亮区变换')}<InfoTip label={t('亮区变换说明')}>{t('可移动、缩放和旋转亮区；区域外的压暗程度在下方统一设置。')}</InfoTip></p>}

    <div className="prop-section inspector-property-row" role="group" aria-label={t('对象旋转')}>
      <label className="object-field inspector-field">{t('旋转角度')}<span className="inspector-input-with-unit">
        <input aria-label={t('对象旋转角度')} type="number" step="any" value={angle} disabled={disabled}
          onChange={e => setAngle(e.target.value)}
          onBlur={applyRotation}
          onKeyDown={e => e.key === 'Enter' && applyRotation()} /> °
      </span></label>
      <div className="object-moves inspector-icon-actions">
        <button aria-label={t('左转 90°')} title={t('左转 90°')} disabled={disabled} onClick={() => rotate((annotation.rotation ?? 0) - 90 * orientation)}><ArrowCounterClockwise size={14} /></button>
        <button aria-label={t('右转 90°')} title={t('右转 90°')} disabled={disabled} onClick={() => rotate((annotation.rotation ?? 0) + 90 * orientation)}><ArrowClockwise size={14} /></button>
      </div>
    </div>

    <div className="prop-section object-order" role="group" aria-label={t('图层顺序')} aria-describedby="annotation-layer-position">
      <div className="inspector-section-heading">
        <div className="field-title">{t('图层顺序')}</div>
        <span className="inspector-value-chip" aria-live="polite">{fixedLayer ? t('固定') : `${order.index + 1} / ${order.count}`}</span>
      </div>
      <p className="compact-accessible-text" id="annotation-layer-position">{annotation.type === 'redact'
        ? t('打码固定在隐私层，不参与图层重排。') : annotation.type === 'spotlight' ? t('聚光区域固定在统一效果层。') : t('普通标注层级：{index} / {count}（后 → 前）', { index: order.index + 1, count: order.count })}</p>
      <div className="object-order-actions">{([
        { action: 'up', label: '上移一层', boundary: order.index === order.count - 1 },
        { action: 'down', label: '下移一层', boundary: order.index === 0 },
        { action: 'front', label: '置顶标注', boundary: order.index === order.count - 1 },
        { action: 'back', label: '置底标注', boundary: order.index === 0 },
      ] as const).map(item => <button key={item.action} disabled={disabled || fixedLayer || item.boundary}
        onClick={() => reorder(item.action)}>{t(item.label)}</button>)}</div>
    </div>

    {/* ─── Resize ─── */}
    {annotation.type === 'text'
      ? null
      : dot ? null
      : <div className="prop-section inspector-field-grid">
          <label className="object-field inspector-field">{t('对象宽度')}<span className="inspector-input-with-unit">
            <input aria-label={t('对象宽度')} type="number" min={path && !bounds.width ? 0 : 1} step="any" value={width} disabled={disabled || (path && !bounds.width)}
              onChange={e => setWidth(Number(e.target.value))}
              onBlur={applyResize}
              onKeyDown={e => e.key === 'Enter' && applyResize()} /> px
          </span></label>
          <label className="object-field inspector-field">{t('对象高度')}<span className="inspector-input-with-unit">
            <input aria-label={t('对象高度')} type="number" min={path && !bounds.height ? 0 : 1} step="any" value={height} disabled={disabled || (path && !bounds.height)}
              onChange={e => setHeight(Number(e.target.value))}
              onBlur={applyResize}
              onKeyDown={e => e.key === 'Enter' && applyResize()} /> px
          </span></label>
        </div>}

    <div className="object-moves inspector-move-actions" aria-label={t('移动选中标注')}>{([
      { aria: '左移标注', title: '左移 1 px', x: -1, y: 0, icon: ArrowLeft },
      { aria: '上移标注', title: '上移 1 px', x: 0, y: -1, icon: ArrowUp },
      { aria: '下移标注', title: '下移 1 px', x: 0, y: 1, icon: ArrowDown },
      { aria: '右移标注', title: '右移 1 px', x: 1, y: 0, icon: ArrowRight },
    ] as const).map(item => <button key={item.aria} aria-label={t(item.aria)} title={t(item.title)} disabled={disabled} onClick={() => move(item.x, item.y)}><item.icon size={14} /></button>)}</div>
    <button className="button secondary full inspector-delete-button" disabled={disabled} onClick={remove}>{t('删除选中标注')}</button>
  </section>;
}
