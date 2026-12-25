import type { DbInfo } from '../../shared/types.ts'
import { type LanguageChoice, useI18n } from '../i18n.ts'
import { Icon } from './Icon.tsx'
import { Segments } from './SearchBar.tsx'
import { SemanticSettings } from './SemanticSettings.tsx'
import type { Semantic } from '../useSemantic.ts'

type Props = { language: LanguageChoice; onLanguage(language: LanguageChoice): void; info: DbInfo | null; importing: boolean; semantic: Semantic }

export function Settings({ language, onLanguage, info, importing, semantic }: Props) {
  const { t, day, longDate } = useI18n()
  return (
    <>
      <button type="button" className="icon-button settings-button" popoverTarget="settings" aria-label={t('settings')} title={t('settings')}>
        <Icon name="settings" />
      </button>
      <div id="settings" popover="auto" className="settings" role="dialog" aria-label={t('settings')}>
        <h2>{t('language')}</h2>
        <Segments
          label={t('language')} value={language} onChange={onLanguage}
          options={[['system', t('languageSystem')], ['ru', 'Русский'], ['en', 'English']]}
        />
        {info !== null && info.releases > 0 && (
          <>
            <h2>{t('database')}</h2>
            <p>{t('releases', { count: info.releases })}</p>
            {info.dumpDate && <p>{t('dumpDate', { date: day(info.dumpDate) })}</p>}
            {info.pendingDumpDate && !importing && <p>{t('dumpUnfinished', { date: day(info.pendingDumpDate) })}</p>}
            {info.updatedAt !== null && <p>{t('updatedAt', { date: longDate(info.updatedAt / 1000) })}</p>}
          </>
        )}
        {semantic.status && (
          <>
            <h2>{t('byMeaning')}</h2>
            <SemanticSettings status={semantic.status} onStart={semantic.start} onPause={semantic.pause} />
          </>
        )}
      </div>
    </>
  )
}
