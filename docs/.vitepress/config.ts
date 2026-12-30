import { execFileSync } from 'node:child_process';
import { defineConfig, type DefaultTheme } from 'vitepress';
import { withMermaid } from 'vitepress-plugin-mermaid';

const REPO = 'https://github.com/pletyvo-social/pletyvo';

/** The docs' own domain, set as the custom domain in the repository's Pages settings. */
const SITE_URL = 'https://docs.pletyvo.social/';

/**
 * Where this build is served: the newest release at the site's root, every
 * release also under `/<tag>/` (docs/scripts/build-versions.sh sets DOCS_BASE
 * from what GitHub Pages reports, so it follows the Pages settings). Locally
 * it is `/`.
 */
const base = process.env.DOCS_BASE ?? '/';

/** The release being built (`v0.1.0`); none in local development. */
const version = process.env.DOCS_VERSION || null;

/**
 * Released versions for the version menu, newest first. The deploy passes
 * the same list to every build (DOCS_VERSIONS, comma-separated: the newest
 * 8 releases, the ones it builds), so older releases learn of newer ones;
 * locally it comes from git's tags, the newest 8 too.
 */
function releasedVersions(): string[] {
  const fromEnv = process.env.DOCS_VERSIONS;
  if (fromEnv !== undefined) return fromEnv.split(',').filter(Boolean);
  try {
    return execFileSync('git', ['tag', '--list', 'v*', '--sort=-v:refname'], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean)
      .slice(0, 8);
  } catch {
    return [];
  }
}

/**
 * The site's address above any version folder, with a trailing slash
 * (`https://docs.pletyvo.social/`). An absolute URL, so VitePress doesn't put
 * this build's base in front of links to other versions. Locally `/`.
 */
const siteRoot = process.env.DOCS_SITE_URL ?? '/';

/** Where this build's pages are, for the sitemap: the root, or a release's folder. */
const pagesUrl = new URL(base, process.env.DOCS_SITE_URL ?? SITE_URL).href;

function versionMenu(latestLabel: string, devLabel: string, localePath: string): DefaultTheme.NavItem {
  const versions = releasedVersions();
  const items = versions.map((tag, i) => ({
    text: i === 0 ? `${tag} (${latestLabel})` : tag,
    // The newest release is the site's root; the others have folders.
    link: i === 0 ? `${siteRoot}${localePath}` : `${siteRoot}${tag}/${localePath}`,
    target: '_self',
  }));
  return { text: version ?? devLabel, items };
}

function guideSidebar(prefix: string, uk: boolean): DefaultTheme.SidebarItem[] {
  const selfHosting = '/self-hosting/';
  const en = uk ? ' (англ.)' : '';
  return [
    {
      text: uk ? 'Для розробників' : 'Developer guide',
      items: [
        { text: uk ? 'Вступ' : 'Introduction', link: `${prefix}guide/introduction` },
        {
          text: uk ? 'Архітектура модулів' : 'Module architecture',
          link: `${prefix}guide/architecture`,
        },
        { text: uk ? 'Схема бази даних' : 'Database schema', link: `${prefix}guide/database` },
        {
          text: uk ? 'Як спілкуються два сервери' : 'How two servers talk',
          link: `${prefix}guide/federation`,
        },
        {
          text: uk ? 'Два сервери для розробки' : 'Two servers for development',
          link: `${prefix}guide/federation-dev`,
        },
        {
          text: uk ? 'Зашифровані повідомлення' : 'Encrypted messages',
          link: `${prefix}guide/encrypted-messages`,
        },
      ],
    },
    {
      text: uk ? 'Рішення' : 'Decisions',
      items: [
        {
          text: uk ? '1. TanStack Query, Zustand і спільні пакети' : '1. TanStack Query, Zustand and shared packages',
          link: `${prefix}adr/0001-shared-data-layer`,
        },
      ],
    },
    {
      text: uk ? 'Власний сервер' : 'Running your own server',
      items: [
        { text: (uk ? 'Огляд' : 'Overview') + en, link: `${selfHosting}` },
        { text: (uk ? 'Docker Compose' : 'Install with Docker Compose') + en, link: `${selfHosting}docker` },
        { text: (uk ? 'Podman Quadlets' : 'Install with Podman Quadlets') + en, link: `${selfHosting}podman` },
        { text: (uk ? 'Caddy і CrowdSec' : 'Caddy and CrowdSec') + en, link: `${selfHosting}caddy-crowdsec` },
        { text: (uk ? 'Зворотний проксі' : 'Reverse proxy') + en, link: `${selfHosting}reverse-proxy` },
        { text: (uk ? 'Налаштування' : 'Configuration') + en, link: `${selfHosting}configuration` },
        { text: (uk ? 'Зберігання медіа' : 'Media storage') + en, link: `${selfHosting}media-storage` },
        { text: (uk ? 'Обслуговування' : 'Operations') + en, link: `${selfHosting}operations` },
      ],
    },
  ];
}

export default withMermaid(
  defineConfig({
    title: 'Pletyvo',
    base,
    cleanUrls: true,
    sitemap: { hostname: pagesUrl },
    lastUpdated: true,
    head: [['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}favicon.svg` }]],

    themeConfig: {
      logo: '/logo.svg',
      // Search runs in the browser over a local index: nothing is sent anywhere.
      search: {
        provider: 'local',
        options: {
          locales: {
            uk: {
              translations: {
                button: { buttonText: 'Пошук', buttonAriaLabel: 'Пошук' },
                modal: {
                  noResultsText: 'Нічого не знайдено',
                  resetButtonTitle: 'Очистити',
                  footer: { selectText: 'обрати', navigateText: 'перейти', closeText: 'закрити' },
                },
              },
            },
          },
        },
      },
      socialLinks: [{ icon: 'github', link: REPO }],
    },

    locales: {
      root: {
        label: 'English',
        lang: 'en',
        description: 'A cosy, federated social network: developer and self-hosting docs.',
        themeConfig: {
          nav: [
            { text: 'Guide', link: '/guide/introduction' },
            { text: 'Self-hosting', link: '/self-hosting/' },
            versionMenu('latest', 'dev', ''),
          ],
          sidebar: guideSidebar('/', false),
          editLink: {
            pattern: `${REPO}/edit/main/docs/:path`,
            text: 'Edit this page on GitHub',
          },
        },
      },
      uk: {
        label: 'Українська',
        lang: 'uk',
        title: 'Плетиво',
        description: 'Затишна федеративна соцмережа: документація для розробників і адміністраторів.',
        themeConfig: {
          nav: [
            { text: 'Посібник', link: '/uk/guide/introduction' },
            { text: 'Власний сервер', link: '/self-hosting/' },
            versionMenu('остання', 'dev', 'uk/'),
          ],
          sidebar: guideSidebar('/uk/', true),
          editLink: {
            pattern: `${REPO}/edit/main/docs/:path`,
            text: 'Редагувати цю сторінку на GitHub',
          },
          outline: { label: 'На цій сторінці' },
          docFooter: { prev: 'Попередня', next: 'Наступна' },
          lastUpdated: { text: 'Оновлено' },
          returnToTopLabel: 'Нагору',
          sidebarMenuLabel: 'Меню',
          darkModeSwitchLabel: 'Тема',
          langMenuLabel: 'Мова',
        },
      },
    },

    // Mermaid is bundled into the site, so its chunk is big; nothing loads from a CDN.
    vite: { build: { chunkSizeWarningLimit: 4000 } },
    mermaid: {
      theme: 'base',
      themeVariables: {
        primaryColor: '#f3ede5',
        primaryBorderColor: '#cdb592',
        primaryTextColor: '#4a3f35',
        lineColor: '#73665a',
        fontFamily: 'Inter, system-ui, sans-serif',
      },
    },
  }),
);
