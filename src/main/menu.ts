import { app, Menu, type MenuItemConstructorOptions } from 'electron'

const LABELS = {
  en: {
    about: 'About', services: 'Services', hide: 'Hide', hideOthers: 'Hide Others', unhide: 'Show All', quit: 'Quit',
    edit: 'Edit', undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select All',
    view: 'View', resetZoom: 'Actual Size', zoomIn: 'Zoom In', zoomOut: 'Zoom Out', togglefullscreen: 'Full Screen',
    window: 'Window', minimize: 'Minimize', zoom: 'Zoom', close: 'Close Window'
  },
  ru: {
    about: 'О программе', services: 'Службы', hide: 'Скрыть', hideOthers: 'Скрыть остальные', unhide: 'Показать все', quit: 'Завершить',
    edit: 'Правка', undo: 'Отменить', redo: 'Повторить', cut: 'Вырезать', copy: 'Копировать', paste: 'Вставить', selectAll: 'Выбрать все',
    view: 'Вид', resetZoom: 'Фактический размер', zoomIn: 'Увеличить', zoomOut: 'Уменьшить', togglefullscreen: 'Полный экран',
    window: 'Окно', minimize: 'Свернуть', zoom: 'Изменить масштаб', close: 'Закрыть окно'
  }
}
type Label = keyof typeof LABELS.en
type Role = Exclude<Label, 'edit' | 'view' | 'window'>

/** In the system language: main does not know the one chosen in the settings. */
export function setMenu(): void {
  const language = app.getPreferredSystemLanguages().map((l) => l.slice(0, 2)).find((l) => l === 'ru' || l === 'en')
  const labels = LABELS[language === 'ru' ? 'ru' : 'en']
  const menu = (label: string, ...groups: Role[][]): MenuItemConstructorOptions => ({
    label,
    submenu: groups.flatMap((roles, i): MenuItemConstructorOptions[] => [
      ...(i > 0 ? [{ type: 'separator' as const }] : []),
      ...roles.map((role) => ({ role, label: labels[role] }))
    ])
  })
  const isMac = process.platform === 'darwin'
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [menu(app.name, ['about'], ['services'], ['hide', 'hideOthers', 'unhide'], ['quit'])] : []),
      menu(labels.edit, ['undo', 'redo'], ['cut', 'copy', 'paste', 'selectAll']),
      menu(labels.view, ['resetZoom', 'zoomIn', 'zoomOut'], ['togglefullscreen']),
      menu(labels.window, isMac ? ['minimize', 'zoom', 'close'] : ['minimize', 'close'])
    ])
  )
}
