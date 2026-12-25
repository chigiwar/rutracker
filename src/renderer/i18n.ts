import { createContext, useContext } from 'react'
import { prefs } from './state.ts'

export type Language = 'ru' | 'en'
export type LanguageChoice = Language | 'system'
type Plural = Partial<Record<Intl.LDMLPluralRule, string>>

const en = {
  categories: 'Categories',
  findCategory: 'Find a category',
  noCategories: 'No such category',
  expand: 'Expand',
  collapse: 'Collapse',
  showDeleted: 'Show deleted releases',
  resizeCategories: 'Category pane width',
  resizeDetails: 'Details pane width',

  search: 'Search',
  searchPlaceholder: 'Search words or a "phrase in quotes"',
  byMeaning: 'By meaning',
  byMeaningHint: 'Finds releases by what they are about, even in other words and in the other language',
  meaningPlaceholder: 'Describe what you are looking for',
  semanticIntro: 'Finds releases by meaning, even in other words. The model ({model}) is downloaded once from huggingface.co; the index takes about {index}. Queries never leave this computer.',
  semanticEnable: 'Download and turn on',
  semanticDownloading: 'Downloading the model: {percent}',
  semanticIndexed: '{percent} indexed',
  semanticReady: 'All releases are indexed',
  semanticPartial: 'Searching {percent} of releases: the index is still being built',
  semanticPause: 'Pause',
  semanticResume: 'Resume',
  semanticWaiting: 'Continues after the import',
  semanticNetwork: 'Could not download the model. Check your connection.',
  semanticBadFile: 'The model file is damaged. Download it again.',
  semanticDiskFull: 'Not enough disk space.',
  semanticModel: 'Could not start the model.',
  semanticUnknown: 'Indexing stopped.',
  clearSearch: 'Clear search',
  asPhrase: 'As a phrase',
  asPhraseHint: 'Words in quotes are found side by side and in this order',
  scope: 'Search in',
  scopeTitle: 'Titles',
  scopeContent: 'Descriptions',
  scopeBoth: 'Everywhere',
  removeCategory: 'Remove “{name}”',
  moreCategories: { one: '{count} more category', other: '{count} more categories' } as Plural,
  clearCategories: 'Clear',
  sort: 'Sort by',
  sortRelevance: 'Relevance',
  sortDate: 'Date',
  sortSize: 'Size',
  sortName: 'Name',
  ascending: 'ascending',
  descending: 'descending',

  results: 'Results',
  releases: { one: '{count} release', other: '{count} releases' } as Plural,
  noResults: 'Nothing found',
  noResultsWords: 'Check the spelling or use fewer words.',
  noResultsPhrase: 'Words in quotes must stand side by side. Try without the quotes.',
  noResultsCategories: 'The search covers only the chosen categories.',
  noResultsInTitles: 'The search covers only titles.',
  noResultsInContent: 'The search covers only descriptions.',
  searchEverywhere: 'Search titles and descriptions',
  allCategories: 'Search all categories',
  searchFailed: 'The search did not work.',
  retry: 'Try again',
  deleted: 'Deleted',

  details: 'Release',
  pickRelease: 'Choose a release to see its description and files',
  detailsFailed: 'The release could not be opened.',
  releaseMissing: 'This release is not in the database.',
  deletedNote: 'Deleted from RuTracker',
  description: 'Description',
  noDescription: 'No description',
  files: 'Files',
  noFiles: 'The dump has no file list for this release',
  copyMagnet: 'Copy magnet',
  magnetCopied: 'Magnet link copied',
  copyFailed: 'Could not copy',
  openTopic: 'Open on RuTracker',
  openFailed: 'Could not open the browser',
  linkCopied: 'Link copied: {url}',
  loadImages: { one: 'Load {count} image', other: 'Load {count} images' } as Plural,
  loadImagesHint: 'The sites that host the images will see your IP address',
  loadImage: 'Load image',
  image: 'Image',
  imageFailed: 'Not loaded',
  spoiler: 'Hidden text',

  saveTorrent: 'Save .torrent',
  peersNotice: 'The app gets the .torrent from other people who share this release. It connects to them, and they will see your IP address.',
  peersAccept: 'Connect and save',
  torrentSearching: 'Looking for people who share it, up to a minute',
  torrentTimeout: 'Nobody answered within a minute. Copy the magnet link instead: your torrent client can keep looking.',
  torrentError: 'The .torrent was not saved. Try again or copy the magnet link.',
  torrentSaved: '.torrent saved',
  torrentTimeoutOther: 'No .torrent found: {name}',
  torrentErrorOther: '.torrent not saved: {name}',
  cancel: 'Cancel',
  close: 'Close',

  welcome: 'Open a RuTracker dump',
  welcomeText: 'The app builds a search database from a file named like rutracker‑20261128.xml.xz. The file itself stays as it is.',
  welcomeNeeds: 'The first import of a full dump needs 25 GB of free disk space and takes about half an hour. You can search as soon as the first releases are in.',
  chooseDump: 'Choose dump file',
  orDrop: 'or drop it on this window',
  dropHere: 'Drop the dump file to import it',
  dumpDate: 'Dump of {date}',
  importUnfinished: 'Import not finished',
  dumpUnfinished: 'The dump of {date} is not fully imported. To finish the update, choose that file again.',
  updateDatabase: 'Update database',
  importing: 'Importing',
  importStarting: 'Reading the file',
  importFinishing: 'Finishing',
  importCancelling: 'Stopping',
  minutesLeft: { one: 'about {count} minute left', other: 'about {count} minutes left' } as Plural,
  hoursLeft: { one: 'about {count} hour left', other: 'about {count} hours left' } as Plural,
  underMinute: 'less than a minute left',
  importDone: 'Database updated',
  importCancelled: 'Import stopped. The releases imported so far are kept. Choose the file again to continue.',
  importCounts: 'Added {added}, updated {updated}, unchanged {unchanged}',
  importFailed: { one: '{count} record could not be read', other: '{count} records could not be read' } as Plural,
  olderTitle: 'This dump is older',
  olderText: 'The database has releases from the dump of {current}, and the chosen file is from {chosen}. Importing it can replace newer descriptions with older ones.',
  olderAccept: 'Import anyway',
  errorBadArchive: 'The file is damaged or not fully downloaded. Releases read before the error are kept. Download the file again and repeat.',
  errorNotADump: 'This is not a RuTracker dump. Choose a file named like rutracker‑20261128.xml.xz.',
  errorDiskFull: 'Not enough disk space. The first import needs 25 GB free. Free some space and repeat.',
  errorUnknown: 'The import stopped because of an error. The releases imported so far are kept. Try again.',
  errorBusy: 'An import is already running.',
  errorNotAFile: 'The file could not be opened. Choose it again.',
  startFailed: 'The database could not be opened.',
  crashed: 'The window stopped working because of an error.',
  reload: 'Reload',

  settings: 'Settings',
  language: 'Language',
  languageSystem: 'System',
  database: 'Database',
  updatedAt: 'Updated {date}'
}

export type MessageKey = keyof typeof en

const ru: { [K in MessageKey]: (typeof en)[K] extends string ? string : Plural } = {
  categories: 'Категории',
  findCategory: 'Найти категорию',
  noCategories: 'Такой категории нет',
  expand: 'Развернуть',
  collapse: 'Свернуть',
  showDeleted: 'Показывать удалённые',
  resizeCategories: 'Ширина панели категорий',
  resizeDetails: 'Ширина панели раздачи',

  search: 'Поиск',
  searchPlaceholder: 'Слова или "фраза в кавычках"',
  byMeaning: 'По смыслу',
  byMeaningHint: 'Находит раздачи по смыслу, даже если в них другие слова или другой язык',
  meaningPlaceholder: 'Опишите, что вы ищете',
  semanticIntro: 'Ищет по смыслу, даже если слова другие. Модель ({model}) скачивается один раз с huggingface.co, индекс займёт около {index}. Запросы не покидают компьютер.',
  semanticEnable: 'Скачать и включить',
  semanticDownloading: 'Модель скачивается: {percent}',
  semanticIndexed: 'Проиндексировано {percent}',
  semanticReady: 'Проиндексированы все раздачи',
  semanticPartial: 'Поиск идёт по {percent} раздач: индекс ещё строится',
  semanticPause: 'Приостановить',
  semanticResume: 'Продолжить',
  semanticWaiting: 'Продолжится после импорта',
  semanticNetwork: 'Не удалось скачать модель. Проверьте подключение.',
  semanticBadFile: 'Файл модели повреждён. Скачайте ещё раз.',
  semanticDiskFull: 'Не хватает места на диске.',
  semanticModel: 'Не удалось запустить модель.',
  semanticUnknown: 'Индексация прервалась.',
  clearSearch: 'Очистить поиск',
  asPhrase: 'Как фразу',
  asPhraseHint: 'Слова в кавычках ищутся рядом и в этом порядке',
  scope: 'Где искать',
  scopeTitle: 'Названия',
  scopeContent: 'Описания',
  scopeBoth: 'Везде',
  removeCategory: 'Убрать «{name}»',
  moreCategories: { one: 'Ещё {count} категория', few: 'Ещё {count} категории', many: 'Ещё {count} категорий', other: 'Ещё {count} категории' },
  clearCategories: 'Сбросить',
  sort: 'Сортировка',
  sortRelevance: 'Релевантность',
  sortDate: 'Дата',
  sortSize: 'Размер',
  sortName: 'Название',
  ascending: 'по возрастанию',
  descending: 'по убыванию',

  results: 'Результаты',
  releases: { one: '{count} раздача', few: '{count} раздачи', many: '{count} раздач', other: '{count} раздачи' },
  noResults: 'Ничего не нашлось',
  noResultsWords: 'Проверьте написание или уберите часть слов.',
  noResultsPhrase: 'Слова в кавычках должны стоять рядом. Попробуйте без кавычек.',
  noResultsCategories: 'Поиск идёт только в выбранных категориях.',
  noResultsInTitles: 'Поиск идёт только в названиях.',
  noResultsInContent: 'Поиск идёт только в описаниях.',
  searchEverywhere: 'Искать в названиях и описаниях',
  allCategories: 'Искать во всех категориях',
  searchFailed: 'Поиск не сработал.',
  retry: 'Повторить',
  deleted: 'Удалена',

  details: 'Раздача',
  pickRelease: 'Выберите раздачу, чтобы увидеть описание и файлы',
  detailsFailed: 'Не удалось открыть раздачу.',
  releaseMissing: 'Этой раздачи нет в базе.',
  deletedNote: 'Удалена с RuTracker',
  description: 'Описание',
  noDescription: 'Описания нет',
  files: 'Файлы',
  noFiles: 'В дампе нет списка файлов этой раздачи',
  copyMagnet: 'Скопировать magnet',
  magnetCopied: 'Magnet-ссылка скопирована',
  copyFailed: 'Не удалось скопировать',
  openTopic: 'Открыть на RuTracker',
  openFailed: 'Не удалось открыть браузер',
  linkCopied: 'Ссылка скопирована: {url}',
  loadImages: { one: 'Загрузить {count} картинку', few: 'Загрузить {count} картинки', many: 'Загрузить {count} картинок', other: 'Загрузить {count} картинки' },
  loadImagesHint: 'Сайты, где лежат картинки, увидят ваш IP‑адрес',
  loadImage: 'Загрузить картинку',
  image: 'Картинка',
  imageFailed: 'Не загрузилась',
  spoiler: 'Скрытый текст',

  saveTorrent: 'Сохранить .torrent',
  peersNotice: 'Программа получает .torrent у других участников раздачи. Она подключится к ним, и они увидят ваш IP‑адрес.',
  peersAccept: 'Подключиться и сохранить',
  torrentSearching: 'Ищем участников раздачи, это до минуты',
  torrentTimeout: 'За минуту никто не ответил. Скопируйте magnet-ссылку: торрент-клиент сможет искать дольше.',
  torrentError: 'Файл .torrent не сохранён. Повторите или скопируйте magnet-ссылку.',
  torrentSaved: 'Файл .torrent сохранён',
  torrentTimeoutOther: 'Не нашёлся .torrent: {name}',
  torrentErrorOther: 'Не сохранён .torrent: {name}',
  cancel: 'Отменить',
  close: 'Закрыть',

  welcome: 'Откройте дамп RuTracker',
  welcomeText: 'Программа создаст базу для поиска из файла с именем вида rutracker‑20261128.xml.xz. Сам файл не изменится.',
  welcomeNeeds: 'Для первого импорта полного дампа нужно 25 ГБ свободного места и примерно полчаса. Искать можно, как только появятся первые раздачи.',
  chooseDump: 'Выбрать файл дампа',
  orDrop: 'или перетащите его в это окно',
  dropHere: 'Отпустите файл дампа, чтобы импортировать его',
  dumpDate: 'Дамп от {date}',
  importUnfinished: 'Импорт не завершён',
  dumpUnfinished: 'Дамп от {date} импортирован не полностью. Чтобы завершить обновление, выберите этот файл ещё раз.',
  updateDatabase: 'Обновить базу',
  importing: 'Импорт',
  importStarting: 'Читаем файл',
  importFinishing: 'Завершаем',
  importCancelling: 'Останавливаем',
  minutesLeft: { one: 'осталась примерно {count} минута', few: 'осталось примерно {count} минуты', many: 'осталось примерно {count} минут', other: 'осталось примерно {count} минуты' },
  hoursLeft: { one: 'остался примерно {count} час', few: 'осталось примерно {count} часа', many: 'осталось примерно {count} часов', other: 'осталось примерно {count} часа' },
  underMinute: 'осталось меньше минуты',
  importDone: 'База обновлена',
  importCancelled: 'Импорт остановлен. Уже импортированные раздачи сохранены. Чтобы продолжить, выберите файл ещё раз.',
  importCounts: 'Добавлено {added}, обновлено {updated}, без изменений {unchanged}',
  importFailed: { one: 'Не удалось прочитать {count} запись', few: 'Не удалось прочитать {count} записи', many: 'Не удалось прочитать {count} записей', other: 'Не удалось прочитать {count} записи' },
  olderTitle: 'Этот дамп старее',
  olderText: 'В базе есть раздачи из дампа от {current}, а выбранный файл от {chosen}. Импорт может заменить новые описания старыми.',
  olderAccept: 'Всё равно импортировать',
  errorBadArchive: 'Файл повреждён или скачан не полностью. Раздачи, прочитанные до ошибки, сохранены. Скачайте файл заново и повторите.',
  errorNotADump: 'Это не дамп RuTracker. Выберите файл с именем вида rutracker‑20261128.xml.xz.',
  errorDiskFull: 'Не хватает места на диске. Для первого импорта нужно 25 ГБ. Освободите место и повторите.',
  errorUnknown: 'Импорт прервался из-за ошибки. Уже импортированные раздачи сохранены. Попробуйте ещё раз.',
  errorBusy: 'Импорт уже идёт.',
  errorNotAFile: 'Не удалось открыть файл. Выберите его ещё раз.',
  startFailed: 'Не удалось открыть базу.',
  crashed: 'Окно перестало работать из-за ошибки.',
  reload: 'Перезагрузить',

  settings: 'Настройки',
  language: 'Язык',
  languageSystem: 'Системный',
  database: 'База',
  updatedAt: 'Обновлена {date}'
}

export const messages = { ru, en }

const UNITS = { ru: ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'], en: ['B', 'KB', 'MB', 'GB', 'TB'] }

/** `28 ноября 2026 г.` would end a sentence with two full stops. */
const withoutG = (date: string) => date.replace(/\sг\.$/, '')

// The dump can contain any number, and formatting a date outside the range of Date throws.
const UNKNOWN = '—'
const isDate = (unixts: number) => Math.abs(unixts * 1000) <= 8.64e15

export function createI18n(lang: Language) {
  const plural = new Intl.PluralRules(lang)
  const integer = new Intl.NumberFormat(lang)
  const precise = new Intl.NumberFormat(lang, { maximumSignificantDigits: 3 })
  const percents = new Intl.NumberFormat(lang, { style: 'percent', maximumFractionDigits: 1 })
  const short = new Intl.DateTimeFormat(lang, lang === 'ru' ? { day: '2-digit', month: '2-digit', year: 'numeric' } : { dateStyle: 'medium' })
  const long = new Intl.DateTimeFormat(lang, { dateStyle: 'long' })
  const longUtc = new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: 'UTC' })

  return {
    lang,
    /** `count` also picks the plural form. */
    t(key: MessageKey, vars: Record<string, string | number> = {}): string {
      const message: string | Plural = messages[lang][key]
      const text = typeof message === 'string' ? message : (message[plural.select(Number(vars.count))] ?? message.other!)
      return text.replace(/\{(\w+)\}/g, (all, name: string) => {
        const value = vars[name]
        return value === undefined ? all : typeof value === 'number' ? integer.format(value) : value
      })
    },
    number: (n: number) => integer.format(n),
    /** Rounded down, so that it is not 100% before the end. */
    percent: (share: number) => percents.format(Math.floor(share * 1000) / 1000),
    /** In units of 1024, as on RuTracker. */
    size(bytes: number): string {
      if (!Number.isFinite(bytes)) return UNKNOWN
      let unit = 0
      let value = bytes
      while (value >= 999.5 && unit < UNITS[lang].length - 1) {
        value /= 1024
        unit++
      }
      return `${unit === UNITS[lang].length - 1 ? integer.format(value) : precise.format(value)} ${UNITS[lang][unit]}`
    },
    /** Short date of a Unix time. */
    date: (unixts: number) => (isDate(unixts) ? short.format(unixts * 1000) : UNKNOWN),
    longDate: (unixts: number) => (isDate(unixts) ? withoutG(long.format(unixts * 1000)) : UNKNOWN),
    /** Long date of a `YYYY-MM-DD`. */
    day: (iso: string) => (Number.isNaN(Date.parse(iso)) ? iso : withoutG(longUtc.format(Date.parse(iso))))
  }
}
export type I18n = ReturnType<typeof createI18n>

export const systemLanguage = (languages: readonly string[]): Language =>
  languages.map((l) => l.slice(0, 2)).find((l): l is Language => l === 'ru' || l === 'en') ?? 'en'

export const languageChoice = () => prefs.get<LanguageChoice>('language', ['system', 'ru', 'en'], 'system')
export const resolveLanguage = (choice: LanguageChoice) => (choice === 'system' ? systemLanguage(navigator.languages) : choice)

export const I18nContext = createContext<I18n>(createI18n('en'))
export const useI18n = () => useContext(I18nContext)
