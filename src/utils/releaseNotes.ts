export interface ReleaseNote {
  version: string
  changes: readonly string[]
}

export const RELEASE_NOTES: readonly ReleaseNote[] = [
  { version: '0.2.80', changes: ['Заметки автоматически подбирают самый крупный шрифт, при котором текст помещается в рамку. Это работает и с заметками из старых проектов.'] },
  { version: '0.2.79', changes: ['L раскладывает выделенные плитки по имени в указанное число рядов. Если поровну не делится, в последних рядах на одну плитку меньше.'] },
  { version: '0.2.78', changes: [
    'Num 0 ставит 0,5×, Num 1–4 — скорость от 1× до 4× у выделенных видео.',
    'Shift добавляет плитки к выделению, Ctrl убирает их. Работает кликом и рамкой.',
    'В импорте ПРМ можно вставить путь к проекту, серии или сцене на Z:.',
    'При первом запуске новой версии появляется уведомление «Что нового». История доступна через правую кнопку мыши.',
  ] },
  { version: '0.2.77', changes: ['ТЗ из Cerebro загружается автоматически при импорте ПРМ.'] },
  { version: '0.2.76', changes: ['Новые прокси сохраняют звук. Для старых прокси звук можно восстановить из доступного исходника.', 'В меню правой кнопки появились хоткеи, инструкция и звук. На видеоплитке есть кнопка динамика.'] },
  { version: '0.2.75', changes: ['Клавиши , и . листают кадры выделенных видео в обеих раскладках.'] },
  { version: '0.2.74', changes: ['Импорт ПРМ и дейлизов сам определяет структуру фильма или сериала.'] },
  { version: '0.2.73', changes: ['ТЗ по ПРМ видно при наведении с Shift. Текст сохраняется в проекте и доступен без подключения к Cerebro.'] },
  { version: '0.2.72', changes: ['Импорт ПРМ умеет брать только последние версии; для дейлизов этот режим включён по умолчанию. На таймлайне видны первый, последний и текущий кадры. Backspace раскладывает до 8 видео в ряд.'] },
  { version: '0.2.70', changes: ['Большие проекты загружают видео по мере появления плиток в поле зрения, чтобы снизить нагрузку.'] },
  { version: '0.2.69', changes: ['Tab скрывает и возвращает верхнюю панель. В текстовых заметках открываются ссылки http, https и Cerebro.'] },
  { version: '0.2.68', changes: ['Поиск по имени видео работает и при другой раскладке.'] },
  { version: '0.2.67', changes: ['Обновлён список важных хоткеев в Shift+H.'] },
  { version: '0.2.66', changes: ['Backspace сортирует видео по имени с учётом чисел.'] },
  { version: '0.2.65', changes: ['Num + и − меняют яркость, Num * и / — гамму всех видео. Num 5 сбрасывает их.'] },
  { version: '0.2.64', changes: ['Меню правой кнопки остаётся в пределах окна.'] },
  { version: '0.2.63', changes: ['Shift+H открывает подсказку с важными хоткеями. Стрелки плавно перемещают холст.'] },
  { version: '0.2.62', changes: ['Звук воспроизводится только у видео под курсором. Клавиша ~ / Ё переключает этот режим.'] },
  { version: '0.2.59', changes: ['Обновлены контекстное меню и инструкция. Добавлены отражение медиа, блокировка элементов и управление прокси на холсте.'] },
  { version: '0.2.57', changes: ['Появились сборки для macOS и улучшилось открытие проектов с медиафайлами.'] },
  { version: '0.2.56', changes: ['Улучшено управление режимами окна.'] },
  { version: '0.2.54', changes: ['Добавлен режим показа облегчённых превью.'] },
  { version: '0.2.52', changes: ['Добавлены импорт папок, прогрев видимого медиа и управление оформлением заметок.'] },
  { version: '0.2.47', changes: ['Перемещение и масштабирование холста стали отзывчивее.'] },
  { version: '0.2.45', changes: ['Улучшено открытие видеопроектов, добавлено окно прогресса загрузки.'] },
  { version: '0.2.43', changes: ['Улучшена работа с путями проектов и медиа.'] },
  { version: '0.2.13', changes: ['Добавлен импорт ПРМ, доработаны размещение плиток и отмена действий.'] },
  { version: '0.2.12', changes: ['Добавлен импорт дейлизов. Развиты backdrop и настройки холста.'] },
  { version: '0.2.10', changes: ['Исправлено создание нового проекта по Ctrl+N.'] },
  { version: '0.2.6', changes: ['Созданные прокси повторно используются после перезапуска.'] },
  { version: '0.2.5', changes: ['Добавлены раскладка видео по сетке и плавное изменение размера плиток.'] },
  { version: '0.2.3', changes: ['Для неподдерживаемых MOV автоматически создаются прокси.'] },
  { version: '0.2.0', changes: ['В ранних версиях появились проекты .previewv, групповые действия с плитками, справка и режим «поверх окон».'] },
]

export function parseReleaseVersion(value: unknown): number[] | null {
  if (typeof value !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value)) return null
  return value.split('.').map(Number)
}

export function compareReleaseVersions(a: string, b: string): number {
  const left = parseReleaseVersion(a) ?? [0, 0, 0]
  const right = parseReleaseVersion(b) ?? [0, 0, 0]
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

export interface ReleaseNoticeInfo { version: string; lastSeenVersion: string | null }

export function shouldShowReleaseNotice({ version, lastSeenVersion }: ReleaseNoticeInfo): boolean {
  return !!parseReleaseVersion(version) && (!lastSeenVersion || compareReleaseVersions(version, lastSeenVersion) > 0)
}

export function releaseNotesSince(version: string, previous: string | null): readonly ReleaseNote[] {
  return RELEASE_NOTES.filter(note =>
    compareReleaseVersions(note.version, version) <= 0 &&
    (!previous || compareReleaseVersions(note.version, previous) > 0),
  )
}
