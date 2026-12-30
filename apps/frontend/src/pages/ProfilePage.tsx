import { ApiError, errorText } from "@pletyvo/api-client/api";
import { albumPath, photosPath } from "@pletyvo/core/albums"
import { friendsCountAfter } from "@pletyvo/core/friends";
import { ACCENT_TOKEN, initialOf, useMyProfile } from "@pletyvo/core/myProfile"
import { publishPost } from "@pletyvo/core/posts"
import { usePosts } from "@pletyvo/core/usePosts";
import { useResource } from "@pletyvo/core/useResource";
import { actorName, avatarColorOf, serverOf } from "@pletyvo/core/views"
import type { AlbumList, Friendship, Post, ProfileSection, ProfileView } from '@pletyvo/types'
import { useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";
import { AlbumCard, AlbumCardPlaceholder } from "../components/AlbumCard";
import { Avatar } from "../components/Avatar";
import { buttonClassName } from "../components/buttonClassName";
import { Card, CardTitle } from "../components/Card";
import { Composer } from "../components/Composer";
import { FriendButton } from "../components/FriendButton";
import { WriteButton } from "../components/WriteButton";
import { LoadState } from "../components/LoadState";
import { PhotoButton } from "../components/PhotoButton";
import type { PhotoAbout } from "../components/PhotoViewer";
import { PendingPosts } from "../components/PendingPosts";
import { PostStream } from "../components/PostStream";
import { VerifiedBadge } from "../components/VerifiedBadge";
import page from "./Page.module.css";
import styles from "./ProfilePage.module.css";

/**
 * A person's page and wall: `/me`, or `/u/:username`, where a person of
 * another server goes by their address (`/u/@name@server`), asked of their
 * server through this one.
 */
export function ProfilePage() {
  // Bumped to read the whole page again: a profile for friends only opens
  // to who has just become one.
  const [opened, setOpened] = useState(0);
  return <Profile key={opened} onOpened={() => setOpened((n) => n + 1)} />;
}

function Profile({ onOpened }: { onOpened: () => void }) {
  const { t, i18n } = useTranslation();
  const { username } = useParams();
  const wall = encodeURIComponent(username ?? "me");
  const { profile: mine } = useMyProfile();
  const profile = useResource<ProfileView>(`/profiles/${wall}`);
  const posts = usePosts(`/walls/${wall}/posts`);
  // Bumped when the person's own photos in posts change, to read the albums again.
  const [photosVersion, setPhotosVersion] = useState(0);
  /**
   * Counts a post in or out; its pictures count among the person's photos
   * when it is their own, on their own wall.
   */
  const recount = (post: Post, by: 1 | -1) => {
    const photos =
      post.author.id === post.wall.id
        ? post.media.filter((media) => !media.video).length * by
        : 0;
    profile.update((p) => ({
      ...p,
      counts: {
        ...p.counts,
        posts: p.counts.posts + by,
        photos: p.counts.photos + photos,
      },
    }));
    if (photos !== 0) setPhotosVersion((v) => v + 1);
  };

  const { loaded } = profile;
  if (
    loaded.status === "failed" &&
    loaded.error instanceof ApiError &&
    loaded.error.status === 404
  ) {
    return (
      <Card>
        <p>{t("profile.notFound")}</p>
      </Card>
    );
  }
  if (loaded.status !== "ready") {
    return (
      <LoadState
        failed={loaded.status === "failed"}
        message={
          loaded.status === "failed" ? errorText(loaded.error) : undefined
        }
        onRetry={profile.retry}
      />
    );
  }

  const view = loaded.data;
  if (view.banned) return <BannedProfile view={view} />;
  if (view.friendsOnly)
    return (
      <FriendsOnlyProfile
        view={view}
        onFriendship={(friendship) => {
          if (friendship === "friends") onOpened();
          else profile.update((p) => ({ ...p, friendship }));
        }}
      />
    );
  if (view.elsewhere) return <ElsewhereProfile view={view} />;
  const isMe = view.isOwner;
  // A person of another server: nothing of theirs is changed from here.
  const remote = serverOf(view.handle) !== serverOf(mine.handle);
  // Their server didn't answer: what this server knows, with no counts.
  const { unreachable } = view;
  const photos = photosPath(isMe ? undefined : remote ? view.handle : view.username);
  const name = actorName(view);
  const { accent, coverPattern, avatar, cover } = view.appearance;
  const about: PhotoAbout = {
    name,
    detail: view.handle,
    avatar: {
      initial: initialOf(name),
      color: avatarColorOf(view.handle),
      src: avatar?.smallUrl,
    },
  };
  // The music and quote blocks, in the page's order, when turned on and filled in:
  // those listed before the wall go above it, the rest below.
  const { sections } = view.appearance.layout;
  const wallAt = sections.includes("wall")
    ? sections.indexOf("wall")
    : sections.length;
  const blocksOf = (part: typeof sections) =>
    part.flatMap((section) => {
      const text =
        section === "music"
          ? view.music
          : section === "quote"
            ? view.quote
            : null;
      return text ? [{ section, text }] : [];
    });
  const blocksAbove = blocksOf(sections.slice(0, wallAt));
  const blocksBelow = blocksOf(sections.slice(wallAt));
  const birthday = view.birthDate
    ? new Date(`${view.birthDate}T00:00:00Z`).toLocaleDateString(
        i18n.resolvedLanguage,
        {
          day: "numeric",
          month: "long",
          timeZone: "UTC",
        },
      )
    : undefined;

  return (
    <main className={page.stack}>
      <Card padded={false} className={styles.hero}>
        <div
          className={styles.cover}
          data-pattern={cover ? "none" : coverPattern}
          style={{ backgroundColor: `var(--color-${ACCENT_TOKEN[accent]})` }}
        >
          {cover && (
            <PhotoButton
              image={cover}
              label={t("photo.openCover")}
              about={about}
              className={styles.coverButton}
              insetFocus
            >
              <img src={cover.url} alt="" className={styles.coverImage} />
            </PhotoButton>
          )}
        </div>
        <div className={styles.identity}>
          <PhotoButton
            image={avatar}
            label={t("photo.openAvatar", { name })}
            about={about}
            className={styles.avatarSpot}
          >
            <Avatar
              initial={initialOf(name)}
              color={avatarColorOf(view.handle)}
              src={avatar?.url}
              size={128}
              ring
              className={styles.avatar}
            />
          </PhotoButton>
          <div className={styles.names}>
            <h1 className={styles.name}>
              {name}
              {view.verified && (
                <VerifiedBadge server={serverOf(view.handle)} />
              )}
            </h1>
            <div className={styles.handle}>{view.handle}</div>
            {view.summary && <p className={styles.bio}>{view.summary}</p>}
          </div>
          {isMe && (
            <div className={styles.actions}>
              <Link
                to="/me/edit#appearance"
                className={buttonClassName("secondary")}
              >
                {t("profile.customize")}
              </Link>
              <Link to="/me/edit" className={buttonClassName("primary")}>
                {t("profile.edit")}
              </Link>
            </div>
          )}
          {!isMe && view.friendship && (
            <div className={styles.actions}>
              <WriteButton handle={view.handle} remote={remote} />
              <FriendButton
                handle={view.handle}
                name={name}
                friendship={view.friendship}
                onChange={(friendship) =>
                  profile.update((p) => ({
                    ...p,
                    friendship,
                    counts: {
                      ...p.counts,
                      friends: friendsCountAfter(
                        p.counts.friends,
                        p.friendship,
                        friendship,
                      ),
                    },
                  }))
                }
              />
            </div>
          )}
        </div>
        {unreachable ? (
          <p role="status" className={styles.note}>
            {t("profile.unreachable", { server: serverOf(view.handle) })}
          </p>
        ) : (
          <div className={styles.stats}>
            {isMe ? (
              <Link to="/friends" className={styles.statLink}>
                <b className={styles.statValue}>{view.counts.friends}</b>{" "}
                {t("profile.friends", { count: view.counts.friends })}
              </Link>
            ) : (
              <div>
                <b className={styles.statValue}>{view.counts.friends}</b>{" "}
                {t("profile.friends", { count: view.counts.friends })}
              </div>
            )}
            <div>
              <b className={styles.statValue}>{view.counts.groups}</b>{" "}
              {t("profile.groups", { count: view.counts.groups })}
            </div>
            {(isMe || (!remote && !!view.counts.stickerPacks)) && (
              <Link
                className={styles.statLink}
                to={isMe ? "/me/stickers" : "/u/" + view.username + "/stickers"}
              >
                <b className={styles.statValue}>
                  {view.counts.stickerPacks ?? 0}
                </b>{" "}
                {t("stickers.packs", { count: view.counts.stickerPacks ?? 0 })}
              </Link>
            )}
            <Link to={photos} className={styles.statLink}>
              <b className={styles.statValue}>{view.counts.photos}</b>{" "}
              {t("profile.photos", { count: view.counts.photos })}
            </Link>
            {view.location && (
              <div>{t("profile.city", { city: view.location })}</div>
            )}
            {birthday && <div>{t("profile.birthday", { date: birthday })}</div>}
            {view.links.map((link) => (
              <a
                key={link.url}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer nofollow ugc"
                className={styles.link}
              >
                {link.label}
              </a>
            ))}
            {isMe && (
              <div>
                <Trans
                  i18nKey="profile.visibleTo"
                  values={{
                    who: t(`profile.visibleWho.${mine.profileVisibility}`),
                  }}
                  components={{ b: <b /> }}
                />
              </div>
            )}
          </div>
        )}
      </Card>

      <ProfileBlocks blocks={blocksAbove} />

      {view.counts.photos > 0 && (
        <ProfilePhotos
          who={wall}
          to={photos}
          count={view.counts.photos}
          version={photosVersion}
        />
      )}

      <Card>
        <CardTitle
          count={
            unreachable
              ? undefined
              : t("profile.wallCount", { count: view.counts.posts })
          }
        >
          {t("profile.wall")}
        </CardTitle>
        {/* Another server's wall is written on there, not from here. */}
        {remote ? null : view.permissions.post ? (
          <Composer
            label={t("profile.writeOnWall")}
            placeholder={
              isMe
                ? t("profile.wallPlaceholder")
                : t("profile.otherWallPlaceholder")
            }
            place={isMe ? "ownWall" : "otherWall"}
            hint={isMe ? undefined : t("composer.hint.otherWall")}
            onSubmit={async (draft) => {
              const post = await publishPost(username ?? "me", draft);
              if (!post) return;
              posts.add(post);
              recount(post, 1);
            }}
          />
        ) : (
          <p className={page.mutedText}>
            {isMe ? t("profile.wallClosed") : t("profile.otherWallClosed")}
          </p>
        )}
      </Card>

      {!remote && (
        <PendingPosts
          walls={view.username ? [view.username] : []}
          onGone={() =>
            void posts
              .refresh()
              .then((fresh) => fresh.forEach((post) => recount(post, 1)))
          }
        />
      )}

      <PostStream
        stream={posts}
        empty={t("post.empty")}
        wallHandle={view.handle}
        onDeleted={(post) => recount(post, -1)}
      />

      <ProfileBlocks blocks={blocksBelow} />
    </main>
  );
}

/**
 * A banned person's page: their name and handle beside the banned picture,
 * and the notice. The server sends nothing else; the wall, photos and
 * friends answer 404, so none of them is shown.
 */
function BannedProfile({ view }: { view: ProfileView }) {
  const { t } = useTranslation();
  const name = actorName(view);
  return (
    <main className={page.stack}>
      <Card>
        <div className={styles.banned}>
          <Avatar
            initial={initialOf(name)}
            color="neutral"
            size={96}
            banned
          />
          <div className={styles.bannedInfo}>
            <h1 className={styles.name}>{name}</h1>
            <div className={styles.handle}>{view.handle}</div>
            <p className={styles.bannedNotice}>{t("profile.banned")}</p>
          </div>
        </div>
      </Card>
    </main>
  );
}

/**
 * The page of a person whose profile only friends see, for someone who
 * isn't one: whose it is, and the button to ask to be friends. The wall and
 * photos answer 404, so none of them is shown.
 */
function FriendsOnlyProfile({
  view,
  onFriendship,
}: {
  view: ProfileView;
  onFriendship: (friendship: Friendship) => void;
}) {
  const { t } = useTranslation();
  const name = actorName(view);
  return (
    <main className={page.stack}>
      <Card>
        <div className={styles.basics}>
          <Avatar
            initial={initialOf(name)}
            color={avatarColorOf(view.handle)}
            src={view.appearance.avatar?.url}
            size={96}
          />
          <div className={styles.basicsInfo}>
            <h1 className={styles.name}>
              {name}
              {view.verified && (
                <VerifiedBadge server={serverOf(view.handle)} />
              )}
            </h1>
            <div className={styles.handle}>{view.handle}</div>
            <p className={styles.elsewhere}>{t("profile.friendsOnly")}</p>
          </div>
          {view.friendship && (
            <div className={styles.actions}>
              <WriteButton handle={view.handle} remote={false} />
              <FriendButton
                handle={view.handle}
                name={name}
                friendship={view.friendship}
                onChange={onFriendship}
              />
            </div>
          )}
        </div>
      </Card>
    </main>
  );
}

/**
 * A person of another server that doesn't answer for its people (not
 * Pletyvo, or an older one): what this server knows of them, and a link to
 * their full page there. No wall, counts or buttons.
 */
function ElsewhereProfile({ view }: { view: ProfileView }) {
  const { t } = useTranslation();
  const name = actorName(view);
  const server = serverOf(view.handle);
  return (
    <main className={page.stack}>
      <Card>
        <div className={styles.basics}>
          <Avatar
            initial={initialOf(name)}
            color={avatarColorOf(view.handle)}
            src={view.appearance.avatar?.url}
            size={96}
          />
          <div className={styles.basicsInfo}>
            <h1 className={styles.name}>{name}</h1>
            <div className={styles.handle}>{view.handle}</div>
            {view.summary && <p className={styles.bio}>{view.summary}</p>}
            <p className={styles.elsewhere}>
              {t("profile.elsewhere", { server })}{" "}
              <a href={view.url} target="_blank" rel="noopener noreferrer">
                {t("profile.openElsewhere", { server })}
              </a>
            </p>
          </div>
        </div>
      </Card>
    </main>
  );
}

/**
 * The first few albums, and «from posts» when there's room. Shown only when
 * there are photos, and in their shape while they load, so the wall under
 * it stays put.
 */
function ProfilePhotos({
  who,
  to,
  count,
  version,
}: {
  who: string;
  to: string;
  count: number;
  /** Changes when the person's photos in posts do: the albums are read again. */
  version: number;
}) {
  const { t } = useTranslation();
  const list = useResource<AlbumList>(`/profiles/${who}/albums`);
  const { refresh } = list;
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    void refresh();
  }, [version, refresh]);
  const { loaded } = list;
  const tiles =
    loaded.status === "ready"
      ? [
          // An empty album has nothing to show here; the photos page lists it.
          ...loaded.data.items
            .filter((album) => album.photoCount > 0)
            .map((album) => ({
            key: album.id,
            to: albumPath(album.id),
            title: album.title,
            count: album.photoCount,
            previews: album.previews,
            })),
          ...(loaded.data.fromPosts.photoCount > 0
            ? [
                {
                  key: "posts",
                  to: `${to}/posts`,
                  title: t("albums.fromPosts.title"),
                  count: loaded.data.fromPosts.photoCount,
                  previews: loaded.data.fromPosts.previews,
                },
              ]
            : []),
        ].slice(0, PROFILE_ALBUMS)
      : null;
  return (
    <Card aria-labelledby="profile-photos">
      <div className={styles.photosHead}>
        <h2 id="profile-photos" className={styles.photosTitle}>
          {t("albums.title")}
        </h2>
        <Link to={to} className={styles.photosAll}>
          {t("albums.all", { count })}
        </Link>
      </div>
      {loaded.status === "failed" ? (
        <p className={page.mutedText}>
          {errorText(loaded.error)}{" "}
          <button type="button" className={styles.retry} onClick={list.retry}>
            {t("app.retry")}
          </button>
        </p>
      ) : (
        <div className={styles.photoAlbums}>
          {tiles
            ? tiles.map((tile) => (
                <AlbumCard
                  key={tile.key}
                  to={tile.to}
                  title={tile.title}
                  detail={t("albums.photos", { count: tile.count })}
                  previews={tile.previews}
                />
              ))
            : Array.from({ length: PROFILE_ALBUMS }, (_, n) => (
                <AlbumCardPlaceholder key={n} />
              ))}
        </div>
      )}
    </Card>
  );
}

/** Albums on the profile: one row. */
const PROFILE_ALBUMS = 3;

/** The music and quote blocks, in the given order, in one card; nothing when there are none. */
function ProfileBlocks({
  blocks,
}: {
  blocks: { section: ProfileSection; text: string }[];
}) {
  const { t } = useTranslation();
  if (blocks.length === 0) return null;
  return (
    <Card className={styles.blocks}>
      {blocks.map((block) =>
        block.section === "quote" ? (
          <figure key="quote" className={styles.quote}>
            <figcaption className="visually-hidden">
              {t("profile.blocks.quote")}
            </figcaption>
            <blockquote className={styles.quoteText}>{block.text}</blockquote>
          </figure>
        ) : (
          <section
            key="music"
            className={styles.block}
            aria-labelledby="profile-music"
          >
            <h2 id="profile-music" className={styles.blockTitle}>
              {t("profile.blocks.music")}
            </h2>
            <p className={styles.blockText}>{block.text}</p>
          </section>
        ),
      )}
    </Card>
  );
}
