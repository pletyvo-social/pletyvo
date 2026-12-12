import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type DragAxis,
  dragAxis,
  dragOffset,
  dragResult,
  PULL_TO_CLOSE,
} from "../lib/photoGesture";
import { Avatar, type AvatarColor } from "./Avatar";
import { Icon } from "./Icon";
import styles from "./PhotoViewer.module.css";

/** One picture the viewer shows: the full one, and the small one while it loads. */
export type Photo = {
  url: string;
  smallUrl?: string;
  width?: number;
  height?: number;
  altText?: string | null;
};

/** Whose pictures they are, shown above them (and under them on a phone). */
export type PhotoAbout = {
  /** A person's or group's name. */
  name: string;
  /** A handle, or where and when: "Board games · 15 min ago". */
  detail?: string;
  avatar: { initial: string; color: AvatarColor; src?: string };
  /** The post's text, as plain text. */
  caption?: string;
};

/** What is open: the pictures, which of them, and whose they are. */
export type PhotoViewing = {
  photos: Photo[];
  index: number;
  about?: PhotoAbout;
};

type Props = {
  viewing: PhotoViewing | null;
  onChange: (viewing: PhotoViewing | null) => void;
};

/** More pictures than this get thumbnails on a phone, not dots. */
const MAX_DOTS = 10;

type Drag = {
  startX: number;
  startY: number;
  axis: DragAxis | null;
  dx: number;
  dy: number;
};

/**
 * A picture over the page, at full size: a post's photos (with previous,
 * next and thumbnails), an avatar or a cover. Built on <dialog>, so focus
 * stays inside, Escape closes and focus goes back to the picture that opened
 * it. Arrow keys, the thumbnails and a sideways swipe go through a post's
 * photos; pulling the picture down closes it on a phone.
 */
export function PhotoViewer({ viewing, onChange }: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const drag = useRef<Drag | null>(null);
  const [offset, setOffset] = useState<{ x: number; y: number } | null>(null);
  const open = viewing !== null;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const count = viewing?.photos.length ?? 0;
  const index = viewing?.index ?? 0;
  const photo = viewing?.photos[index];
  const about = viewing?.about;
  const hasPrevious = index > 0;
  const hasNext = index < count - 1;
  const show = (next: number) => {
    if (viewing && next >= 0 && next < count && next !== index)
      onChange({ ...viewing, index: next });
  };
  const close = () => onChange(null);

  const endDrag = (cancelled: boolean) => {
    const current = drag.current;
    drag.current = null;
    setOffset(null);
    if (!current || cancelled) return;
    const result = dragResult(
      current.axis,
      current.dx,
      current.dy,
      index,
      count,
    );
    if (result === "close") close();
    else if (result === "next") show(index + 1);
    else if (result === "previous") show(index - 1);
  };

  // Pulled down, the dark around the picture fades, as a sign it will close.
  const pull = offset ? Math.min(1, offset.y / (PULL_TO_CLOSE * 2)) : 0;
  const counter =
    count > 1 ? t("photo.counter", { n: index + 1, count }) : null;

  return (
    <dialog
      ref={ref}
      className={styles.viewer}
      style={{ "--pull": pull } as CSSProperties}
      data-backdrop
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClose={() => {
        if (open) close();
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") show(index + 1);
        else if (e.key === "ArrowLeft") show(index - 1);
      }}
      onClick={(e) => {
        // A click beside the picture closes, as on a backdrop.
        if (
          e.target instanceof HTMLElement &&
          e.target.dataset.backdrop !== undefined
        )
          close();
      }}
    >
      {photo && (
        <div className={styles.stage} data-backdrop>
          <div className={styles.bar}>
            {about ? (
              <Author
                about={about}
                titleId={titleId}
                className={styles.barAuthor}
              />
            ) : (
              <h2 id={titleId} className={styles.title}>
                {t("photo.title")}
              </h2>
            )}
            {counter && (
              <span className={styles.counter} aria-live="polite">
                {counter}
              </span>
            )}
            <a
              href={photo.url}
              download
              target="_blank"
              rel="noopener"
              onClick={(e) => {
                // A browser downloads only same-origin links itself; a picture
                // on another server (a media domain, a CDN) is fetched instead.
                if (isSameOrigin(photo.url)) return;
                e.preventDefault();
                void downloadFrom(photo.url);
              }}
              className={styles.barButton}
              aria-label={t("photo.download")}
              title={t("photo.download")}
            >
              <Icon name="download" size={18} />
            </a>
            <button
              type="button"
              className={`${styles.barButton} ${styles.close}`}
              onClick={close}
              autoFocus
            >
              <Icon name="close" size={20} />
              <span className="visually-hidden">{t("photo.close")}</span>
            </button>
          </div>

          <div
            className={styles.frame}
            data-backdrop
            onTouchStart={(e) => {
              const touch = e.touches[0];
              // Two fingers zoom the page: that's the browser's, not a drag.
              if (!touch || e.touches.length > 1) {
                drag.current = null;
                setOffset(null);
                return;
              }
              drag.current = {
                startX: touch.clientX,
                startY: touch.clientY,
                axis: null,
                dx: 0,
                dy: 0,
              };
            }}
            onTouchMove={(e) => {
              const current = drag.current;
              const touch = e.touches[0];
              if (!current || !touch) return;
              current.dx = touch.clientX - current.startX;
              current.dy = touch.clientY - current.startY;
              current.axis ??= dragAxis(current.dx, current.dy);
              if (current.axis)
                setOffset(
                  dragOffset(
                    current.axis,
                    current.dx,
                    current.dy,
                    index,
                    count,
                  ),
                );
            }}
            onTouchEnd={() => endDrag(false)}
            onTouchCancel={() => endDrag(true)}
          >
            <Picture key={photo.url} photo={photo} offset={offset} />
            {hasPrevious && (
              <button
                type="button"
                className={`${styles.step} ${styles.previous}`}
                onClick={() => show(index - 1)}
                aria-label={t("photo.previous")}
              >
                <Icon name="chevronLeft" size={24} />
              </button>
            )}
            {hasNext && (
              <button
                type="button"
                className={`${styles.step} ${styles.next}`}
                onClick={() => show(index + 1)}
                aria-label={t("photo.next")}
              >
                <Icon name="chevronRight" size={24} />
              </button>
            )}
          </div>

          <div
            className={styles.footer}
            data-backdrop
            data-many={count > MAX_DOTS || undefined}
          >
            {count > 1 && viewing && (
              <div
                className={styles.thumbnails}
                role="group"
                aria-label={t("photo.thumbnails")}
              >
                {viewing.photos.map((item, n) => (
                  <Thumbnail
                    key={`${n}:${item.url}`}
                    photo={item}
                    current={n === index}
                    onSelect={() => show(n)}
                  >
                    {t("photo.counter", { n: n + 1, count })}
                  </Thumbnail>
                ))}
              </div>
            )}
            {count > 1 && count <= MAX_DOTS && (
              <div
                className={styles.dots}
                role="group"
                aria-label={t("photo.thumbnails")}
              >
                {viewing?.photos.map((item, n) => (
                  <button
                    key={`${n}:${item.url}`}
                    type="button"
                    className={styles.dotButton}
                    aria-label={t("photo.counter", { n: n + 1, count })}
                    aria-current={n === index || undefined}
                    onClick={() => show(n)}
                  >
                    <span className={styles.dot} data-current={n === index} />
                  </button>
                ))}
              </div>
            )}
            {count > 1 && (
              <p className={styles.hint} aria-hidden="true">
                {t("photo.swipeHint")}
              </p>
            )}
            {(about || photo.altText) && (
              <div className={styles.caption}>
                {about && (
                  <Author about={about} className={styles.captionAuthor} />
                )}
                {about?.caption && (
                  <p className={styles.captionText}>{about.caption}</p>
                )}
                {photo.altText && <p className={styles.alt}>{photo.altText}</p>}
              </div>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}

/** The avatar, name and detail of whose pictures they are. */
function Author({
  about,
  titleId,
  className,
}: {
  about: PhotoAbout;
  titleId?: string;
  className: string;
}) {
  const Name = titleId ? "h2" : "span";
  return (
    <div className={`${styles.author} ${className}`}>
      <Avatar
        initial={about.avatar.initial}
        color={about.avatar.color}
        src={about.avatar.src}
        size={36}
        className={styles.authorAvatar}
      />
      <span className={styles.authorText}>
        <Name id={titleId} className={styles.authorName}>
          {about.name}
        </Name>
        {about.detail && (
          <span className={styles.authorDetail}>{about.detail}</span>
        )}
      </span>
    </div>
  );
}

/** A small copy of one picture, which shows it when pressed. */
function Thumbnail({
  photo,
  current,
  onSelect,
  children,
}: {
  photo: Photo;
  current: boolean;
  onSelect: () => void;
  children: string;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Keeps the current one in sight in a long row.
    if (current)
      ref.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [current]);
  return (
    <button
      ref={ref}
      type="button"
      className={styles.thumbnail}
      aria-current={current || undefined}
      aria-label={children}
      onClick={onSelect}
    >
      <img
        src={photo.smallUrl ?? photo.url}
        alt=""
        loading="lazy"
        decoding="async"
      />
    </button>
  );
}

/**
 * The full picture, over its small copy (blurred) until it has loaded. Never
 * cropped. With its size known, both copies take the exact box the picture
 * will fill, so nothing moves when the full one arrives. If the full one
 * can't load, the small one shows sharp, with a way to try again.
 */
function Picture({
  photo,
  offset,
}: {
  photo: Photo;
  offset: { x: number; y: number } | null;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<"loading" | "loaded" | "failed">(
    "loading",
  );
  const [attempt, setAttempt] = useState(0);
  const sized = Boolean(photo.width && photo.height);
  const style = {
    ...(sized && { "--ratio": `${photo.width} / ${photo.height}` }),
    ...(offset && { transform: `translate(${offset.x}px, ${offset.y}px)` }),
  } as CSSProperties;
  return (
    <>
      <div
        className={styles.picture}
        data-sized={sized}
        data-dragging={offset !== null}
        style={style}
        data-backdrop={sized ? undefined : ""}
      >
        {photo.smallUrl && state !== "loaded" && (
          <img
            src={photo.smallUrl}
            alt={state === "failed" ? (photo.altText ?? "") : ""}
            className={
              state === "failed"
                ? styles.image
                : `${styles.image} ${styles.placeholder}`
            }
            draggable={false}
          />
        )}
        {state !== "failed" && (
          <img
            key={attempt}
            src={photo.url}
            alt={photo.altText ?? ""}
            className={styles.image}
            data-loaded={state === "loaded"}
            draggable={false}
            onLoad={() => setState("loaded")}
            onError={() => setState("failed")}
          />
        )}
      </div>
      {state === "failed" && (
        <div className={styles.failed} role="alert">
          <p>{t("photo.failed")}</p>
          <button
            type="button"
            className={styles.retry}
            onClick={() => {
              setState("loading");
              setAttempt((n) => n + 1);
            }}
          >
            {t("app.retry")}
          </button>
        </div>
      )}
    </>
  );
}

function isSameOrigin(url: string): boolean {
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** Saves a picture from another server, or opens it when that server won't share it. */
async function downloadFrom(url: string) {
  try {
    const response = await fetch(url, { mode: "cors", credentials: "omit" });
    if (!response.ok) throw new Error(`${response.status}`);
    const blob = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = blob;
    link.download = decodeURIComponent(
      new URL(url).pathname.split("/").pop() || "photo",
    );
    link.click();
    setTimeout(() => URL.revokeObjectURL(blob), 1000);
  } catch {
    window.open(url, "_blank", "noopener");
  }
}
