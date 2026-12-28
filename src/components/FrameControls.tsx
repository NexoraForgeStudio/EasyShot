import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { builtinFrames, defaultFrame, defaultImageFrameLayout, imageFrameAspects, parseImageFrameLayout } from '../shared/frame';
import type { FramePreset, FrameStyle, ImageFrameLayout, Rect, Result } from '../shared/model';
import { normalizeBackground } from '../render';
import { drawBlurredBackground, drawFrameBackground } from '../shared/frame-background';
import { blurEffectNames, blurEffects } from '../shared/frame-blur';
import { ColorControl } from './ColorControl';
import { InfoTip } from './InfoTip';
import { t } from '../shared/messages';

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}
// The gallery draws the wallpaper itself instead of a flat gradient, so each swatch previews the art it applies.
function WallpaperPreview({ frame }: { frame: FrameStyle }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current, context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    canvas.width = 96; canvas.height = 96;
    drawFrameBackground(context, frame);
  }, [frame]);
  return <canvas ref={canvasRef} aria-hidden="true" />;
}
// Each blur swatch shows the current picture behind the actual effect, so the four choices differ visibly.
function BlurPreview({ frame, preview, crop }: { frame: FrameStyle; preview?: string; crop: Rect }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { x, y, width, height } = crop;
  useEffect(() => {
    const canvas = canvasRef.current, context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    canvas.width = 96; canvas.height = 96;
    let active = true;
    const paint = (source?: CanvasImageSource) => {
      if (!active) return;
      const sample = document.createElement('canvas');
      sample.width = 96; sample.height = 96;
      const draw = sample.getContext('2d');
      if (!draw) return;
      if (source && width > 0 && height > 0) { draw.imageSmoothingQuality = 'high'; draw.drawImage(source, x, y, width, height, 0, 0, 96, 96); }
      else {
        draw.fillStyle = '#0b1220'; draw.fillRect(0, 0, 96, 96);
        draw.fillStyle = '#38bdf8'; draw.fillRect(8, 10, 46, 30);
        draw.fillStyle = '#f472b6'; draw.fillRect(28, 46, 58, 26);
        draw.fillStyle = '#facc15'; draw.fillRect(10, 74, 28, 14);
      }
      drawBlurredBackground(context, frame, sample, 96, 96);
      sample.width = 0; sample.height = 0;
    };
    if (!preview) { paint(); return; }
    const image = new Image();
    image.src = preview;
    void image.decode().then(() => paint(image)).catch(() => paint());
    return () => { active = false; };
  }, [frame.background, frame.blur, preview, x, y, width, height]);
  return <canvas ref={canvasRef} aria-hidden="true" />;
}
function sameFrame(a: FrameStyle, b: FrameStyle): boolean {
  return a.background === b.background && a.color === b.color && a.colorEnd === b.colorEnd &&
    a.padding === b.padding && a.radius === b.radius && a.shadow === b.shadow && a.blur === b.blur &&
    a.wallpaper === b.wallpaper && a.image?.source === b.image?.source &&
    (a.layout?.aspect ?? 'native') === (b.layout?.aspect ?? 'native') &&
    (a.layout?.horizontal ?? 'center') === (b.layout?.horizontal ?? 'center') &&
    (a.layout?.vertical ?? 'center') === (b.layout?.vertical ?? 'center');
}

export function FrameControls({ value, crop, disabled, apply, imageComposition = false, hint, preview, slidersFirst = false }: {
  value?: FrameStyle; crop: Rect; disabled: boolean; apply: (frame: FrameStyle) => FrameStyle | void; imageComposition?: boolean; slidersFirst?: boolean; hint?: ReactNode; preview?: string;
}) {
  const [frame, setFrame] = useState(value ?? defaultFrame);
  const [presets, setPresets] = useState<FramePreset[]>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const locked = disabled || pending;
  const applyTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const liveFrameRef = useRef(frame);
  useEffect(() => { liveFrameRef.current = frame; }, [frame]);
  // A newer explicit action supersedes any debounced slider write still waiting; the live frame already
  // carries that slider value, so dropping the timer cannot lose it. The guest may return the frame it
  // actually committed (e.g. after filling in default padding); adopt it at once so the next edit starts
  // from that frame instead of this pre-adjustment snapshot.
  function applyNow(next: FrameStyle) {
    clearTimeout(applyTimeoutRef.current);
    const applied = apply(next) ?? next;
    liveFrameRef.current = applied; setFrame(applied);
  }
  function applyDebounced(update: Partial<FrameStyle>) {
    const next = { ...liveFrameRef.current, ...update };
    liveFrameRef.current = next;
    setFrame(next);
    clearTimeout(applyTimeoutRef.current);
    // The timer lands after another control may have committed, so patch the live frame instead of this snapshot.
    applyTimeoutRef.current = setTimeout(() => {
      const applied = apply({ ...liveFrameRef.current, ...update }) ?? liveFrameRef.current;
      liveFrameRef.current = applied; setFrame(applied);
    }, 16);
  }
  const layout = frame.layout ?? defaultImageFrameLayout;
  let layoutError = '';
  if (imageComposition) {
    try { parseImageFrameLayout(layout); }
    catch (failure) { layoutError = failure instanceof Error ? failure.message : t('图片构图无效'); }
  }
  useEffect(() => setFrame(value ?? defaultFrame), [value]);
  const selectedSavedPreset = presets?.find(preset => sameFrame(frame, presetFrame(preset.frame)));
  const selectedBuiltinPreset = builtinFrames.find(preset => preset.name !== '无效果' && sameFrame(frame, presetFrame(preset.frame)));
  useEffect(() => {
    let active = true;
    window.easyshot.framePresets().then(result => { if (active) setPresets(unwrap(result)); })
      .catch(error => { if (active) setError(error instanceof Error ? error.message : t('读取背景预设失败')); });
    return () => { active = false; };
  }, []);
  async function run(action: () => Promise<void>) {
    if (locked) return;
    setPending(true); setError('');
    try { await action(); }
    catch (error) { setError(t('背景操作失败：{error}', { error: error instanceof Error ? error.message : t('请重试') })); }
    finally { setPending(false); }
  }
  function presetFrame(value: FrameStyle): FrameStyle {
    if (imageComposition) return value;
    const { layout: _layout, ...appearance } = value;
    return appearance;
  }
  function changeLayout(update: Partial<ImageFrameLayout>) {
    try {
      const next = parseImageFrameLayout({ ...layout, ...update }), { layout: _layout, ...appearance } = frame;
      const newFrame = next.aspect === 'native' && next.horizontal === 'center' && next.vertical === 'center' ? appearance : { ...appearance, layout: next };
      applyNow(newFrame); setError('');
    } catch (failure) { setError(failure instanceof Error ? failure.message : t('图片构图无效')); }
  }
  const sliders = <>
    <div className="frame-slider-row">
      <span className="frame-slider-label">{t('留白')}</span>
      <input type="range" aria-label={t('画面留白')} min="0" max="200" step="1" value={Math.min(200, frame.padding)} disabled={locked}
        onChange={event => applyDebounced({ padding: Number(event.target.value) })} />
      <span className="frame-slider-value">{frame.padding}</span>
    </div>
    <div className="frame-slider-row">
      <span className="frame-slider-label">{t('圆角')}</span>
      <input type="range" aria-label={t('画面圆角')} min="0" max="64" step="1" value={Math.min(64, frame.radius)} disabled={locked}
        onChange={event => applyDebounced({ radius: Number(event.target.value) })} />
      <span className="frame-slider-value">{frame.radius}</span>
    </div>
    <div className="frame-slider-row">
      <span className="frame-slider-label">{t('阴影')}</span>
      <input type="range" aria-label={t('阴影强度')} min="0" max="2" step="1" value={(['none', 'soft', 'strong'] as const).indexOf(frame.shadow)} disabled={locked}
        onChange={event => applyNow({ ...frame, shadow: (['none', 'soft', 'strong'] as const)[Number(event.target.value)] })} />
      <span className="frame-slider-value">{frame.shadow === 'none' ? t('无') : frame.shadow === 'soft' ? t('柔和') : t('浓重')}</span>
    </div>
  </>;
  return <section className="frame-controls" aria-label={t('背景与留白')}>
    <h2>{t('背景与留白')}{hint && <InfoTip label={t('背景与留白说明')}>{hint}</InfoTip>}</h2>
    <div className="frame-preset-row">
      <span className="frame-preset-label">{t('预设')}</span>
      <button type="button" className="frame-none-button" disabled={locked}
        aria-label={t('无背景效果')}
        onClick={() => applyNow(imageComposition && frame.layout ? { ...defaultFrame, layout: frame.layout } : defaultFrame)}>{t('无')}</button>
      <details className="frame-preset-picker">
        <summary className="frame-preset-trigger">{selectedSavedPreset?.name ?? selectedBuiltinPreset ? t(selectedSavedPreset?.name ?? selectedBuiltinPreset!.name) : t('选择预设')}</summary>
        <div className="frame-preset-menu">
          {builtinFrames.filter(preset => preset.name !== '无效果').map(preset => <button key={preset.name} type="button" disabled={locked}
            onClick={event => { applyNow({ ...presetFrame(preset.frame) }); event.currentTarget.closest('details')?.removeAttribute('open'); }}>{t(preset.name)}</button>)}
          {presets?.length ? <div className="frame-preset-menu-divider" /> : null}
          {presets?.map(preset => <button key={preset.id} type="button" disabled={locked}
            onClick={event => { applyNow(presetFrame(preset.frame)); event.currentTarget.closest('details')?.removeAttribute('open'); }}>{preset.name}</button>)}
        </div>
      </details>
    </div>

    {builtinFrames.some(p => p.frame.background === 'gradient') && <>
      <div className="frame-section-header"><span>{t('渐变')}</span></div>
      <div className="frame-swatch-grid">
        {builtinFrames.filter(p => p.frame.background === 'gradient').map(p => (
          <button type="button" key={p.name}
            className={`frame-swatch${sameFrame(frame, presetFrame(p.frame)) ? ' active' : ''}`}
            disabled={locked} title={t(p.name)} aria-label={t(p.name)}
            aria-pressed={sameFrame(frame, presetFrame(p.frame))}
            onClick={() => applyNow({ ...presetFrame(p.frame) })}
            style={{ background: `linear-gradient(135deg, ${p.frame.color}, ${p.frame.colorEnd ?? p.frame.color})` }}
          />
        ))}
      </div>
    </>}

    {slidersFirst && sliders}
    {builtinFrames.some(p => p.frame.background === 'wallpaper') && <>
      <div className="frame-section-header"><span>{t('壁纸')}</span></div>
      <div className="frame-swatch-grid">
        {builtinFrames.filter(p => p.frame.background === 'wallpaper').map(p => (
          <button type="button" key={p.name}
            className={`frame-swatch${sameFrame(frame, presetFrame(p.frame)) ? ' active' : ''}`}
            disabled={locked} title={t(p.name)} aria-label={t(p.name)}
            aria-pressed={sameFrame(frame, presetFrame(p.frame))}
            onClick={() => applyNow({ ...presetFrame(p.frame) })}
          >
            <WallpaperPreview frame={p.frame} />
          </button>
        ))}
        <button type="button" className="frame-swatch frame-swatch-import" disabled={locked} title={t('导入背景图片')} aria-label={t('导入背景图片')}
          onClick={() => void run(async () => {
            const imported = unwrap(await window.easyshot.importBackground());
            if (imported) {
              const image = await normalizeBackground(imported);
              const { wallpaper: _wallpaper, blur: _blur, ...base } = frame;
              applyNow({ ...base, background: 'image', image });
            }
          })}>
          <svg width="20" height="20" fill="none" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
        </button>
      </div>
    </>}

    <div className="frame-section-header"><span>{t('模糊')}</span></div>
    <div className="frame-swatch-grid">
      {blurEffects.map(effect => {
        const active = frame.background === 'blurred' && frame.blur === effect;
        return <button type="button" key={effect}
          className={`frame-swatch${active ? ' active' : ''}`}
          disabled={locked} title={t(blurEffectNames[effect])} aria-label={t(blurEffectNames[effect])}
          aria-pressed={active}
          onClick={() => {
            const { image: _image, wallpaper: _wallpaper, ...base } = frame;
            applyNow({ ...base, background: 'blurred', blur: effect, padding: frame.padding > 0 ? frame.padding : 24 });
          }}>
          <BlurPreview frame={{ ...frame, background: 'blurred', blur: effect }} preview={preview} crop={crop} />
        </button>;
      })}
    </div>

    <div className="frame-section-header"><span>{t('颜色')}</span></div>
    <div className="frame-plain-colors">
      {(['#ff453a', '#ff9f0a', '#ffd60a', '#30d158', '#0a84ff', '#bf5af2', '#ff375f',
        '#8e8e93', '#48484a', '#1c1c1e', '#d0d5dd', '#f2f3f5', '#ffffff'] as const).map(c => (
        <button type="button" key={c}
          className={`frame-plain-dot${frame.background === 'solid' && frame.color === c ? ' active' : ''}`}
          disabled={locked} title={c} aria-label={c}
          style={{ background: c, ...(c === '#ffffff' || c === '#f2f3f5' || c === '#d0d5dd' ? { border: '1.5px solid #d0d5dd' } : {}) }}
          onClick={() => { const { blur: _blur, ...base } = frame; applyNow({ ...base, background: 'solid', color: c }); }}
        />
      ))}
      <button type="button"
        className={`frame-plain-dot frame-plain-dot-transparent${frame.background === 'transparent' ? ' active' : ''}`}
        disabled={locked} title={t('透明')} aria-label={t('透明')}
        onClick={() => { const { image: _i, wallpaper: _w, blur: _b, ...base } = frame; applyNow({ ...base, background: 'transparent' }); }}
      />
    </div>

    {(frame.background === 'solid' || frame.background === 'gradient') && (
      <div className="frame-color-controls">
        <ColorControl scope={frame} label={frame.background === 'gradient' ? t('渐变起始色') : t('背景颜色')} value={frame.color} disabled={locked} change={color => applyNow({ ...frame, color })} />
        {frame.background === 'gradient' && <ColorControl scope={frame} label={t('渐变终点色')} value={frame.colorEnd} disabled={locked} change={colorEnd => applyNow({ ...frame, colorEnd })} />}
      </div>
    )}

    {frame.background === 'image' && (
      <div className="frame-image-indicator">
        <button type="button" className="frame-swatch active" disabled={locked} title={t('当前背景图片')} aria-label={t('当前背景图片')} aria-pressed={true}
          style={{ background: `linear-gradient(135deg, ${frame.color ?? '#888'}, ${frame.colorEnd ?? frame.color ?? '#444'})` }}
          onClick={() => applyNow({ ...frame, background: 'image' })} />
        <button className="button secondary" disabled={locked} style={{ flex: 1, fontSize: 10 }} onClick={() => void run(async () => {
          const imported = unwrap(await window.easyshot.importBackground());
          if (imported) {
            const image = await normalizeBackground(imported);
            const { wallpaper: _wallpaper, blur: _blur, ...base } = frame;
            applyNow({ ...base, background: 'image', image });
          }
        })}>{t('更换背景图片')}</button>
      </div>
    )}

    {!slidersFirst && sliders}

    {imageComposition && <>
      <label>{t('输出比例')}<select aria-label={t('图片输出比例')} disabled={locked} value={layout.aspect} onChange={event => {
        const aspect = imageFrameAspects.find(value => value === event.target.value);
        if (aspect) changeLayout({ aspect });
      }}>{imageFrameAspects.map(aspect => <option key={aspect} value={aspect}>{aspect === 'native' ? t('自适应') : aspect}</option>)}</select></label>
    </>}

    <div className="saved-frame-presets">{presets?.map(p => <div key={p.id}>
      <button type="button" aria-label={t('使用预设 {name}', { name: p.name })} aria-pressed={sameFrame(frame, presetFrame(p.frame))} disabled={locked} onClick={() => applyNow(presetFrame(p.frame))}>{p.name}</button>
      <button type="button" aria-label={t('删除预设 {name}', { name: p.name })} disabled={locked} onClick={() => void run(async () => setPresets(unwrap(await window.easyshot.deleteFramePreset(p.id))))}>{t('删除')}</button>
    </div>)}</div>

    {(error || layoutError) && <p className="frame-error" role="alert">{error || layoutError}</p>}
  </section>;
}
