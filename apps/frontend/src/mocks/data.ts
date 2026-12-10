/**
 * Mock data until the backend exists. User-written content (names, posts)
 * is not translated: it is shown as its author wrote it.
 */

export type Gender = 'male' | 'female'

export type User = {
  id: string
  name: string
  /** Fediverse-style handle: @name@server */
  handle: string
  initial: string
  avatarColor: AvatarColor
  gender?: Gender
  bio?: string
  city?: string
  stats?: { friends: number; groups: number; photos: number }
}

export type Group = {
  id: string
  slug: string
  name: string
  handle: string
  server: string
  initial: string
  avatarColor: AvatarColor
  description: string
  memberCount: number
  moderators: string[]
}

export type Persona = {
  id: string
  groupId: string
  name: string
  initial: string
  avatarColor: AvatarColor
}

/** Avatar backgrounds are theme tokens, so they follow the palette. */
export type AvatarColor = 'header' | 'active' | 'neutral' | 'badge' | 'header-control'

export type Post = {
  id: string
  author:
    | { kind: 'user'; userId: string }
    | { kind: 'group'; groupId: string }
    | { kind: 'persona'; personaId: string }
  /** Whose wall (user id) or which group the post lives in */
  target?: { kind: 'wall'; userId: string } | { kind: 'group'; groupId: string }
  role?: 'admin' | 'persona'
  createdAt: string
  text: string
  picture?: string
  likes: number
  liked?: boolean
  comments: number
  firstComment?: { userId: string; text: string }
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

export const ME_ID = 'serhii'
export const HOME_SERVER = 'pletyvo.social'

export const users: Record<string, User> = {
  serhii: {
    id: 'serhii',
    name: 'Сергій Коваленко',
    handle: '@serhii@pletyvo.social',
    initial: 'С',
    avatarColor: 'active',
    gender: 'male',
    bio: 'Граю в настолки, фотографую старі трамваї, шукаю компанію на DnD по суботах.',
    city: 'Київ',
    stats: { friends: 148, groups: 12, photos: 86 },
  },
  oksana: {
    id: 'oksana',
    name: 'Оксана Мельник',
    handle: '@oksana@hromada.org.ua',
    initial: 'О',
    avatarColor: 'badge',
    gender: 'female',
  },
  andrii: {
    id: 'andrii',
    name: 'Андрій Бондар',
    handle: '@andrii@lviv.social',
    initial: 'А',
    avatarColor: 'neutral',
    gender: 'male',
  },
  hlib: {
    id: 'hlib',
    name: 'Майстер Гліб',
    handle: '@hlib@hromada.org.ua',
    initial: 'Г',
    avatarColor: 'header-control',
    gender: 'male',
  },
}

export const groups: Record<string, Group> = {
  'dnd-kyiv': {
    id: 'dnd-kyiv',
    slug: 'dnd-kyiv',
    name: 'Підземелля по суботах',
    handle: '@dnd-kyiv@hromada.org.ua',
    server: 'hromada.org.ua',
    initial: 'П',
    avatarColor: 'header-control',
    description: 'Кампанія DnD 5e у Києві та онлайн. Сесії щосуботи. Новачкам раді, кубики позичимо.',
    memberCount: 312,
    moderators: ['Оксана', 'Майстер Гліб'],
  },
  tram: {
    id: 'tram',
    slug: 'tram',
    name: 'Трамваї Києва',
    handle: '@tram@pletyvo.social',
    server: 'pletyvo.social',
    initial: 'Т',
    avatarColor: 'header',
    description: 'Історія, фото й маршрути київського трамвая.',
    memberCount: 1840,
    moderators: ['Сергій Коваленко'],
  },
  'boardgames-lviv': {
    id: 'boardgames-lviv',
    slug: 'boardgames-lviv',
    name: 'Настолки Львова',
    handle: '@boardgames@lviv.social',
    server: 'lviv.social',
    initial: 'Н',
    avatarColor: 'neutral',
    description: 'Зустрічі в антикафе щочетверга.',
    memberCount: 590,
    moderators: ['Андрій Бондар'],
  },
}

export const myGroupIds = ['dnd-kyiv', 'tram', 'boardgames-lviv']

export const personas: Record<string, Persona> = {
  torvald: {
    id: 'torvald',
    groupId: 'dnd-kyiv',
    name: 'Торвальд, дварф-клірик',
    initial: 'Т',
    avatarColor: 'header-control',
  },
  elvira: {
    id: 'elvira',
    groupId: 'dnd-kyiv',
    name: 'Елвіра Срібнолиста',
    initial: 'Е',
    avatarColor: 'badge',
  },
}

/** The signed-in user's persona per group (future feature, mocked). */
export const myPersonaByGroup: Record<string, string> = { 'dnd-kyiv': 'torvald' }

export const wallPosts: Post[] = [
  {
    id: 'w1',
    author: { kind: 'user', userId: 'oksana' },
    target: { kind: 'wall', userId: 'serhii' },
    createdAt: minutesAgo(95),
    text: 'З днем народження! Чекаю тебе в суботу на партію, кубики вже купила. Торт за мною.',
    likes: 12,
    comments: 3,
  },
  {
    id: 'w2',
    author: { kind: 'user', userId: 'serhii' },
    target: { kind: 'wall', userId: 'serhii' },
    createdAt: minutesAgo(60 * 20),
    text: 'Знайшов на Подолі трамвай 1960-х у ідеальному стані. Фото в альбомі «Трамваї».',
    likes: 31,
    comments: 7,
  },
  {
    id: 'w3',
    author: { kind: 'user', userId: 'andrii' },
    target: { kind: 'wall', userId: 'serhii' },
    createdAt: minutesAgo(60 * 24 * 6),
    text: 'Пам’ятаєш, як ми в 2011 сиділи у групі «Настолки Києва»? Тепер можна так само, тільки без реклами.',
    likes: 8,
    comments: 1,
  },
]

export const feedPosts: Post[] = [
  {
    id: 'f1',
    author: { kind: 'group', groupId: 'dnd-kyiv' },
    createdAt: minutesAgo(15),
    text: 'Сесія 14 переноситься на неділю, 17:00. Майстер обіцяє дракона, тож прокачайте персонажів.',
    likes: 24,
    comments: 9,
    firstComment: { userId: 'oksana', text: 'Мій бард уже пише пісню про цього дракона.' },
  },
  {
    id: 'f2',
    author: { kind: 'user', userId: 'andrii' },
    createdAt: minutesAgo(60),
    text: 'Перший сніг у Львові. Ратуша як з листівки.',
    picture: 'Ратуша під снігом',
    likes: 57,
    comments: 4,
  },
  {
    id: 'f3',
    author: { kind: 'group', groupId: 'tram' },
    createdAt: minutesAgo(60 * 22),
    text: 'Збираємо архівні фото маршруту №12. Скидайте у коментарі, найкращі підемо у спільний альбом.',
    likes: 40,
    comments: 22,
  },
]

export const groupPosts: Post[] = [
  {
    id: 'g1',
    author: { kind: 'user', userId: 'hlib' },
    target: { kind: 'group', groupId: 'dnd-kyiv' },
    role: 'admin',
    createdAt: minutesAgo(15),
    text: 'Сесія 14 переноситься на неділю, 17:00. Майстер обіцяє дракона, тож прокачайте персонажів.',
    likes: 24,
    comments: 9,
  },
  {
    id: 'g2',
    author: { kind: 'persona', personaId: 'elvira' },
    target: { kind: 'group', groupId: 'dnd-kyiv' },
    role: 'persona',
    createdAt: minutesAgo(120),
    text: 'Елвіра нарешті розшифрувала карту з таверни. Шлях лежить через Болотяний перевал, беріть теплі плащі.',
    likes: 15,
    comments: 6,
  },
  {
    id: 'g3',
    author: { kind: 'persona', personaId: 'torvald' },
    target: { kind: 'group', groupId: 'dnd-kyiv' },
    role: 'persona',
    createdAt: minutesAgo(60 * 26),
    text: 'Торвальд клянеться бородою предків, що цього разу не відчинятиме підозрілі скрині. Майже напевно.',
    likes: 33,
    comments: 11,
  },
]

export const groupMembers: { initial: string; avatarColor: AvatarColor }[] = [
  { initial: 'О', avatarColor: 'header' },
  { initial: 'Г', avatarColor: 'header-control' },
  { initial: 'А', avatarColor: 'neutral' },
  { initial: 'М', avatarColor: 'badge' },
  { initial: 'Л', avatarColor: 'active' },
  { initial: 'К', avatarColor: 'header' },
  { initial: 'Д', avatarColor: 'neutral' },
  { initial: 'Н', avatarColor: 'header-control' },
]

export const unreadMessages = 3
export const federatedServerCount = 4

/** Display info for a post author, resolved from the mocks. */
export function resolveAuthor(post: Post) {
  const a = post.author
  if (a.kind === 'user') {
    const u = users[a.userId]
    return { name: u.name, handle: u.handle, initial: u.initial, avatarColor: u.avatarColor, href: `/u/${u.id}`, shape: 'round' as const, gender: u.gender }
  }
  if (a.kind === 'group') {
    const g = groups[a.groupId]
    return { name: g.name, handle: g.handle, initial: g.initial, avatarColor: g.avatarColor, href: `/g/${g.slug}`, shape: 'square' as const, gender: undefined }
  }
  const p = personas[a.personaId]
  return { name: p.name, handle: undefined, initial: p.initial, avatarColor: p.avatarColor, href: undefined, shape: 'round' as const, gender: undefined }
}

export function serverOf(handle: string | undefined) {
  return handle?.split('@').at(-1)
}

/**
 * What this server says about itself before sign-in. Will come from the
 * backend (NodeInfo `openRegistrations` / an instance endpoint).
 */
export type InstanceInfo = {
  host: string
  /** The admin can close sign-ups for the whole server. */
  registrationOpen: boolean
  /** Optional note from the admin, shown when sign-ups are closed. Not translated. */
  registrationClosedMessage?: string
  /** Optional admin-written description of the server. Not translated. */
  description?: string
  userCount: number
  /** Admin-written server rules, shown at /rules. Not translated. */
  rules: string[]
}

export const instance: InstanceInfo = {
  host: HOME_SERVER,
  registrationOpen: true,
  registrationClosedMessage: 'Сервер поки для друзів і знайомих. Відкриємо реєстрацію, щойно переїдемо на потужніше залізо.',
  description: 'Перший сервер Плетива. Українською, без реклами й алгоритмів.',
  userCount: 128,
  rules: [
    'Поважайте одне одного: без образ, цькування й мови ворожнечі.',
    'Без реклами, спаму та AI-згенерованого контенту.',
    'Не публікуйте чужі особисті дані без згоди.',
    'Дотримуйтеся законів України.',
  ],
}
