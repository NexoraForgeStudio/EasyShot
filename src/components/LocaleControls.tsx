import { useState } from 'react';
import { useLocale } from '../locale';
import { t } from '../shared/messages';
import { parseLocalePreference } from '../shared/locale';
import type { LocalePreference } from '../shared/model';

export function LocaleControls() {
  const state = useLocale();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<LocalePreference>();
  async function save(preference?: LocalePreference) {
    setPending(true); setError('');
    try {
      const result = preference === undefined ? await window.easyshot.locale() : await window.easyshot.setLocale(preference);
      if (!result.ok) throw new Error(result.error);
      setRetry(undefined);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setError(preference === undefined
        ? t('界面语言读取失败：{reason}', { reason })
        : t('界面语言保存失败：{reason}', { reason }));
      setRetry(preference);
    } finally { setPending(false); }
  }
  return <section className="appearance-controls" aria-label={t('界面语言设置')} aria-busy={pending}>
    <label>{t('界面语言')}<select aria-label={t('界面语言')} value={state.preference} disabled={pending || Boolean(state.error)} onChange={event => void save(parseLocalePreference(event.currentTarget.value))}>
      <option value="system">{t('跟随系统')}</option><option value="zh-CN">简体中文</option><option value="en">English</option>
    </select></label>
    {pending && <p aria-live="polite">{t('正在更新界面语言设置…')}</p>}
    {(error || state.error) && <div className="appearance-error" role="alert">
      <p>{error || state.error}</p>
      <button disabled={pending} onClick={() => void save(retry)}>{retry ? t('重试保存界面语言') : t('重新读取界面语言设置')}</button>
    </div>}
  </section>;
}
