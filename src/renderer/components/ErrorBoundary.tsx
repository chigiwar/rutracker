import { Component, type ReactNode } from 'react'
import { createI18n, languageChoice, resolveLanguage } from '../i18n.ts'

/** Without it, an error while rendering would leave an empty window. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })

  render() {
    if (!this.state.failed) return this.props.children
    const { t } = createI18n(resolveLanguage(languageChoice()))
    return (
      <div className="starting" role="alert">
        <p>{t('crashed')} <button type="button" onClick={() => location.reload()}>{t('reload')}</button></p>
      </div>
    )
  }
}
