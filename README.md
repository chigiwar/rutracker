# RuTracker Browser

Программа для просмотра и поиска по локальной копии неофициального дампа RuTracker
(`rutracker-ГГГГММДД.xml.xz`). Дамп превращается в базу на вашем компьютере, дальше поиск работает
без интернета. [In English](#in-english)

- Поиск по названиям и описаниям, с учётом форм слов, и поиск фраз
- Поиск по смыслу на русском и английском, с моделью на вашем компьютере
- Дерево категорий: можно найти нужные и выбрать сразу несколько
- Сортировка по дате, размеру, названию и релевантности
- Описание и список файлов каждой раздачи, magnet-ссылка, сохранение `.torrent`
- Русский и английский интерфейс, светлая и тёмная тема

Содержимое раздач программа не скачивает. Числа сидов в дампе нет.

## Запуск и сборка

Нужен Node.js 26 (с ним программа проверялась).

```sh
npm install
npm run dev     # запуск для разработки
npm test        # тесты
npm run dist    # сборка программы в release/
```

Если npm не запустил установочные скрипты и Electron не скачался, выполните
`node node_modules/electron/install.js`.

`npm run dist` собирает программу для Mac с процессором Apple:
`release/mac-arm64/RuTracker Browser.app` и `.dmg` рядом. На Windows и Linux программа не проверялась.

На Linux `make linux` собирает программу в `release/linux-unpacked/`, а `make linux-install` добавляет её
ярлык в меню приложений, на рабочий стол и в панель GNOME. `make linux-uninstall` убирает ярлык.
Поиску по смыслу нужна библиотека `libgomp1`: `sudo apt install libgomp1`, если её нет.

### Сборка с пустой и с заполненной базой

```sh
make app        # программа с пустой базой
make dmg        # то же и .dmg
make app-full   # программа с базой внутри, в release/full/
make dmg-full   # то же и .dmg, около 14 ГБ
```

В полную сборку попадает база этой программы с вашего Mac. Другую задаёт `DB`:
`make app-full DB=/путь/rutracker.db`. База с незаконченным импортом не подойдёт.

При первом запуске полная сборка копирует базу в папку данных, дальше её можно обновлять как обычно.
Если там уже есть раздачи, они остаются, а база из сборки не используется.

- Первый запуск идёт 1,5–4 минуты, и окна всё это время нет: macOS проверяет все 18 ГБ. Дальше
  программа открывается сразу.
- Перенесите программу из `.dmg` в «Программы», а не запускайте прямо оттуда. Тогда копия базы не займёт
  места, пока вы её не обновите.

### Если macOS не открывает программу

Программа не подписана сертификатом Apple. Собранная на этом же Mac, она открывается сразу. Если она
скачана или передана с другого Mac, macOS её заблокирует:

1. Перенесите программу из `.dmg` в «Программы» и попробуйте открыть. Закройте предупреждение.
2. Откройте «Системные настройки» → «Конфиденциальность и безопасность» и внизу нажмите
   «Всё равно открыть».

То же самое в Терминале:

```sh
xattr -dr com.apple.quarantine "/Applications/RuTracker Browser.app"
```

Делайте это, только если доверяете тому, от кого получили программу.

## Первый импорт и обновление

1. Нажмите «Выбрать файл дампа» или перетащите `.xml.xz` в окно. Распаковывать его не нужно.
2. Для первого импорта нужно 25 ГБ свободного места. Искать можно сразу, как появятся первые раздачи.
3. Импорт можно остановить. Чтобы продолжить, выберите тот же файл: уже импортированное пропускается.

Когда выйдет новый дамп, нажмите «Обновить базу» и выберите его. Новые раздачи добавятся, изменённые
обновятся. Раздачи, которых в новом дампе нет, остаются в базе. Удалённые с RuTracker скрыты, их
включает «Показывать удалённые». Дамп старее текущего программа импортирует только после подтверждения.

То же самое без окна программы, в Терминале:

```sh
make import     # новая база с нуля, около 35 минут
make update     # добавить новый дамп к текущей базе, быстрее
```

Обе команды берут самый новый `rutracker-ГГГГММДД.xml.xz` из «Загрузок». Другой файл:
`make import DUMP=/путь/файл.xml.xz`.

`make import` собирает базу рядом со старой и заменяет её только в конце, поэтому на это время нужно ещё
25 ГБ. Искать в старой базе при этом можно, но для замены программу придётся закрыть: команда об этом
напишет и подождёт. Не обновляйте в это время базу из программы: замена сотрёт это обновление. Раздач,
которых нет в новом дампе, в новой базе не будет. Остановить можно через Ctrl+C, та же команда потом
продолжит.

Если обновление прервалось, в базе остаются и старые, и новые данные. Поиск работает, а под категориями
написано, какой дамп импортирован не полностью. Выберите этот файл ещё раз, чтобы закончить. До этого
любой дамп старее него, даже прежний, тоже потребует подтверждения.

## Поиск

| Запрос | Что найдётся |
| --- | --- |
| `ключ от всех дверей` | все эти слова, в любом месте и порядке |
| `"ключ от"` | слова рядом и в этом порядке; кавычки «ёлочки» тоже подходят |
| `"мастер и маргарита" mp3` | фраза и ещё одно слово |

- Формы слов находятся сами: `ключи` найдёт и `ключ`, и `ключей`. Внутри фраз тоже.
- Последнее слово ищется и как начало слова, если в нём хотя бы 3 буквы: `одисс` найдёт «Одиссея».
  Пробел после слова или кавычки это отключают.
- Знаки и операторы (`AND`, `*`, `-`, `+`) особого значения не имеют.
- Рядом со строкой поиска выбирается, где искать: в названиях, описаниях или везде.

### Поиск по смыслу

Находит раздачи, даже если в них другие слова или другой язык: `фильм про космос` найдёт и
«Как устроена Вселенная». Хорошо подходит для сюжетов, тем и жанров, хуже для настроения. Точное название
быстрее найти обычным поиском.

1. Откройте настройки и в разделе «По смыслу» нажмите «Скачать и включить». Модель (241 МБ) скачается один раз.
2. Программа построит индекс. На Apple M1 это 13–26 часов. Искать можно сразу, но только по готовой части,
   начиная с новых раздач.
3. Включите «По смыслу» в строке поиска. Показываются 200 самых близких раздач.

- Индексацию можно приостановить, а программу закрыть: она продолжит с того же места. Пока идёт работа,
  Mac не засыпает сам.
- После обновления базы индексируются только новые и изменённые раздачи.
- Индекс лежит в самой базе и занимает около 1,5 ГБ. Полная сборка берёт его с собой, и он попадает даже в
  уже существующую базу, если в ней индекса нет. Модель на новом компьютере скачивается отдельно.
- На Linux модель работает на процессоре, без видеокарты, и индекс строится в несколько раз дольше. Быстрее
  скопировать файл `rutracker.db` с Mac, где индекс готов: закройте программу на обоих компьютерах, а на
  Linux удалите старые `rutracker.db-wal` и `rutracker.db-shm`. Индекс подходит обеим системам,
  а модель (241 МБ) скачается при первом запуске сама, потому что поиск в этой базе уже включён.

## Что видно другим

- **«Сохранить .torrent»** подключается к трекеру, сети DHT и другим участникам раздачи. Они увидят
  ваш IP-адрес. Скачивается только описание торрента, не содержимое.
- **Картинки** в описаниях загружаются только по вашей команде. Сайты, где они лежат, увидят ваш IP-адрес.
- **Модель** для поиска по смыслу скачивается один раз с huggingface.co, и только после нажатия
  кнопки или если вы скопировали базу, в которой он уже включён.
- Поиск, в том числе по смыслу, просмотр и копирование magnet-ссылки в сеть не выходят.

## Где лежит база

На Mac `~/Library/Application Support/rutracker-browser/rutracker.db`, на Linux
`~/.config/rutracker-browser/rutracker.db`, и рядом файлы `-wal` и `-shm`. Чтобы
начать заново, закройте программу и удалите все три. Полная сборка после этого снова
возьмёт базу, которая была в ней. Другую папку для данных задаёт ключ
`--user-data-dir=/полный/путь`.

## Измерения

Дамп от 28.11.2026 (4,28 ГБ в архиве), Mac с Apple M1 и 16 ГБ памяти.

| | |
| --- | --- |
| Раздач в дампе | 2 872 683, из них 92 195 удалённых |
| Первый импорт | 33,5 минуты |
| Размер базы | 18,3 ГБ |
| Память во время импорта | до 2,1 ГБ |
| Обновление тем же файлом, без изменений | 4,5 минуты |
| Поиск `фильм` (310 212 раздач), `"ключ от"`, `ключ от всех дверей` | 0,3–0,6 с |
| Весь список по названию | меньше 0,1 с |
| Поиск по смыслу, по полному индексу | 0,7–1 с |
| Первый поиск по смыслу после запуска | до 10 с |
| Начало очень частого слова, например `про` (2,5 млн раздач) | до 3,7 с |

Время поиска включает паузу 0,25 с после ввода. Если базы ещё нет в кэше диска, как после перезагрузки,
первый список после запуска может появиться только через 2,3 с, а первый поиск по релевантности
занимает до 1,3 с. Во время импорта частые слова ищутся до 3 с.

## In English

Desktop app for browsing and searching a local copy of the unofficial RuTracker dump
(`rutracker-YYYYMMDD.xml.xz`). The interface is in Russian and English.

- **Run:** `npm install`, then `npm run dev`. **Package** (macOS, Apple silicon): `npm run dist`, the
  result is in `release/`. Windows and Linux are untested.
- **Linux:** `make linux` builds `release/linux-unpacked/`, `make linux-install` adds a launcher to the app
  menu, the desktop and the GNOME dock, `make linux-uninstall` removes it.
  Search by meaning needs `libgomp1` and runs on the processor, so indexing takes several times longer:
  copy `rutracker.db` from a Mac that has the index instead, with the app closed on both.
  The model (241 MB) then downloads by itself on the first start.
- **Empty or filled:** `make app` / `make dmg` package the app with an empty database, `make app-full` /
  `make dmg-full` with yours inside (`DB=<path>` for another). The first start of a filled build takes
  1.5-4 minutes without a window, because macOS scans all 18 GB. It never replaces existing releases.
- **Unsigned app:** if it was downloaded or copied from another Mac, try to open it once, then press
  "Open Anyway" in System Settings → Privacy & Security. Do this only if you trust the source.
- **Import:** choose the `.xml.xz` or drop it on the window, no unpacking. The first import needs 25 GB
  of free space. "Update database" with a newer dump adds and updates releases.
- **Import from the terminal:** `make import` makes a new database and replaces the old one when it is
  complete; `make update` adds a dump to the current one. Both take the newest dump in `~/Downloads`, or
  `DUMP=<path>`, and write to the app's database (`~/Library/Application Support/rutracker-browser/`
  on macOS, `~/.config/rutracker-browser/` on Linux), or `DB=<path>`.
- **Interrupted update:** search still works, and a note below the categories names the dump that is not
  fully imported. Choose that file again to finish. Until then, any older dump needs a confirmation.
- **Search:** all words must match, in any form. `"words in quotes"` must be adjacent and in order. The
  last word also matches as a prefix from 3 letters on.
- **Search by meaning:** finds releases in other words or in the other language. Turn it on in the settings:
  it downloads a model once (241 MB, huggingface.co) and builds an index inside the database (about 1.5 GB,
  13-26 hours on an M1). You can pause it, close the app and search the finished part meanwhile. Queries
  stay on your computer. A search takes 0.7-1 s, the first one after a start up to 10 s.
- **Privacy:** saving a `.torrent` connects to a tracker, DHT and peers, and shows them your IP address.
  Images load only when you ask. Everything else works offline.
- **Database:** `~/Library/Application Support/rutracker-browser/rutracker.db`.
- **Measured** (dump of 2026-11-28, Apple M1, 16 GB): 2,872,683 releases, first import 33.5 minutes,
  database 18.3 GB, up to 2.1 GB of memory, update with the same file 4.5 minutes, usual searches
  0.3-0.6 s, very common prefixes up to 3.7 s.
