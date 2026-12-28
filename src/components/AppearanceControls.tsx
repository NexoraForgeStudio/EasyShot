import { useState } from 'react';
import { useAppearance } from '../appearance';
import { t } from '../shared/messages';
import { parseAppearancePreference } from '../shared/appearance';
import type { AppearancePreference } from '../shared/model';

export function AppearanceControls() {
  const state = useAppearance();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<AppearancePreference>();
  async function save(preference?: AppearancePreference) {
    setPending(true); setError('');
    try {
      const result = preference === undefined ? await window.easyshot.appearance() : await window.easyshot.setAppearance(preference);
      if (!result.ok) throw new Error(result.error);
      setRetry(undefined);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setError(preference === undefined
        ? t('外观设置读取失败：{reason}', { reason })
        : t('外观设置保存失败：{reason}', { reason }));
      setRetry(preference);
    } finally { setPending(false); }
  }
  return <section className="appearance-controls" aria-label={t('应用外观设置')} aria-busy={pending}>
    <label>{t('应用外观')}<select aria-label={t('应用外观')} value={state.preference} disabled={pending || Boolean(state.error)} onChange={event => void save(parseAppearancePreference(event.currentTarget.value))}>
      <option value="system">{t('跟随系统')}</option><option value="light">{t('浅色')}</option><option value="dark">{t('深色')}</option>
    </select></label>
    {pending && <p aria-live="polite">{t('正在更新外观设置…')}</p>}
    {(error || state.error) && <div className="appearance-error" role="alert">
      <p>{error || state.error}</p>
      <button disabled={pending} onClick={() => void save(retry)}>{retry ? t('重试保存外观') : t('重新读取外观设置')}</button>
    </div>}
  </section>;
}

export function AppearanceWarning() {
  const state = useAppearance();
  return state.error ? <aside className="appearance-window-warning" role="alert">{state.error} {t('请在主窗口重新读取外观设置。')}</aside> : null;
}
