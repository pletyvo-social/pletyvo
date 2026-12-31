import {
  type Bounds,
  DOUBLE_TAP_TIME,
  doubleTapZoom,
  type DragAxis,
  dragAxis,
  dragOffset,
  dragResult,
  isDoubleTap,
  NO_ZOOM,
  panZoom,
  pinchZoom,
  type Point,
  PULL_TO_CLOSE,
  settleZoom,
  type Tap,
  type Zoom,
} from "@pletyvo/core/photoGesture";
import type { AvatarColor } from "@pletyvo/core/views";
import {
  type ComponentProps,
  type CSSProperties,
  type Ref,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "./ActorAvatar";
import { Avatar } from "./Avatar";
import { Icon } from "./Icon";
import styles from "./PhotoViewer.module.css";

/** One picture the viewer shows: the full one, and the small one while it loads. */
export type Photo = {
  url: string;
  smallUrl?: string;
  width?: number;
  height?: number;
  altText?: string | null;
  /** This picture's own words (an album photo's caption), in place of `about.caption`. */
  caption?: string | null;
};

/** Whose pictures they are, shown above them (and under them on a phone). */
export type PhotoAbout = {
  /** A person's or group's name. */
  name: string;
  /** A handle, or where and when: "Board games · 15 min ago". */
  detail?: string;
  /** A post's author, drawn as everywhere (`ActorAvatar`); or, for what isn't such an actor (a profile's own photos), a letter or picture. */
  avatar: { actor: ComponentProps<typeof ActorAvatar>["actor"] } | { initial: string; color: AvatarColor; src?: string; banned?: boolean };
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

/** What the fingers on the picture are doing. */
type Gesture =
  /** One finger on a whole picture: a swipe or a pull. */
  | ({ kind: "drag" } & Drag)
  /** Two fingers zooming, from `start`; `zoom` is where they have got to. */
  | { kind: "pinch"; start: Zoom; middle: Point; distance: number; zoom: Zoom }
  /** One finger moving a zoomed picture, from where it landed. */
  | { kind: "pan"; start: Zoom; x: number; y: number; zoom: Zoom };

/**
 * A picture over the page, at full size: a post's photos (with previous,
 * next and thumbnails), an avatar or a cover. Built on <dialog>, so focus
 * stays inside, Escape closes and focus goes back to the picture that opened
 * it. Arrow keys, the thumbnails and a sideways swipe go through a post's
 * photos; pulling the picture down closes it on a phone. Two fingers zoom
 * the picture, a double tap zooms in or out, and one finger moves it zoomed.
 */
export function PhotoViewer({ viewing, onChange }: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const previousRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const pictureRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  // The finger down now while it may be a tap on the picture, and the tap before it.
  const tap = useRef<Tap | null>(null);
  const lastTap = useRef<Tap | null>(null);
  const [offset, setOffset] = useState<{ x: number; y: number } | null>(null);
  // How the picture is zoomed, and which picture: another one opens whole.
  const [zoomed, setZoomed] = useState<
    { key: string; zoom: Zoom; moving: boolean } | null
  >(null);
  // The picture whose download failed, to offer opening it instead.
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const open = viewing !== null;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // Safari on iOS may still zoom the page when two fingers pinch the picture,
  // whatever touch-action says: that pinch is the picture's. Only while
  // fingers are on it: Safari on a Mac sends the same event for a trackpad
  // pinch, which zooms the page as ever.
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const keep = (e: Event) => {
      if (gesture.current) e.preventDefault();
    };
    dialog.addEventListener("gesturestart", keep);
    return () => dialog.removeEventListener("gesturestart", keep);
  }, []);

  const count = viewing?.photos.length ?? 0;
  const index = viewing?.index ?? 0;
  const photo = viewing?.photos[index];
  const about = viewing?.about;
  const caption = photo?.caption || about?.caption;
  // Pictures with words of their own (an album's): the room for them stays
  // the same from one to the next, so the picture doesn't jump.
  const ownCaptions = viewing?.photos.some((item) => item.caption) ?? false;
  const zoomKey = `${index}:${photo?.url}`;
  // Another picture, or the viewer closed: the next one shows whole, where
  // it belongs, even if a finger was moving the last one.
  const [shownKey, setShownKey] = useState(zoomKey);
  if (shownKey !== zoomKey) {
    setShownKey(zoomKey);
    setZoomed(null);
    setOffset(null);
  }
  const zoom = zoomed?.key === zoomKey ? zoomed.zoom : NO_ZOOM;
  // Two fingers moving together move the picture even before it grows.
  const zooming = zoom.scale !== 1 || zoom.x !== 0 || zoom.y !== 0;
  // Kept until a zoomed picture has eased back whole, so it never spills
  // over the bar and the captions.
  const clipped = zoomed?.key === zoomKey;
  const setZoom = (next: Zoom, moving: boolean) =>
    setZoomed({ key: zoomKey, zoom: next, moving });

  // Another picture: a finger still down, or a tap on the last one, has
  // nothing to do with it.
  useEffect(() => {
    gesture.current = null;
    tap.current = null;
    lastTap.current = null;
  }, [zoomKey]);

  // Turned sideways, the frame changes size: a zoomed picture comes back
  // inside its edges.
  useEffect(() => {
    const frame = frameRef.current;
    if (!zooming || !frame || typeof ResizeObserver === "undefined") return;
    let size = sizeOf(frame);
    const observer = new ResizeObserver(() => {
      if (sizeOf(frame) === size || gesture.current) return;
      size = sizeOf(frame);
      const bounds = boundsOf(frame, pictureRef.current);
      setZoomed(
        (current) =>
          current && { ...current, zoom: settleZoom(current.zoom, bounds) },
      );
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [zooming]);
  const hasPrevious = index > 0;
  const hasNext = index < count - 1;
  const show = (next: number) => {
    if (viewing && next >= 0 && next < count && next !== index)
      onChange({ ...viewing, index: next });
  };
  const close = () => {
    setUnsaved(null);
    onChange(null);
  };

  // The arrow that had focus goes at the first or last photo: the other one
  // (or ×) takes it, so the arrow keys still reach the viewer.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog?.open || dialog.contains(document.activeElement)) return;
    for (const button of [previousRef.current, nextRef.current, closeRef.current]) {
      button?.focus();
      if (button && document.activeElement === button) return;
    }
  }, [index]);

  const endDrag = (current: Drag, cancelled: boolean) => {
    gesture.current = null;
    setOffset(null);
    if (cancelled) return;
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
  const transform = offset
    ? `translate(${offset.x}px, ${offset.y}px)`
    : zooming
      ? `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`
      : undefined;
  const moving =
    offset !== null || (zoomed?.key === zoomKey && zoomed.moving);

  const measure = () => boundsOf(frameRef.current, pictureRef.current);
  /** The zoom now: a pinch's or a move's may be ahead of the last render. */
  const zoomNow = () => {
    const current = gesture.current;
    return current && current.kind !== "drag" ? current.zoom : zoom;
  };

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
        // A click beside the picture closes, as on a backdrop; not while it
        // is zoomed, when the first way out is zooming out.
        if (
          !zooming &&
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
                setUnsaved(null);
                // A browser downloads only same-origin links itself; a picture
                // on another server (a media domain, a CDN) is fetched instead.
                if (isSameOrigin(photo.url)) return;
                e.preventDefault();
                const url = photo.url;
                void downloadFrom(url).then((saved) => {
                  if (!saved && ref.current?.open) setUnsaved(url);
                });
              }}
              className={`${styles.barButton} ${styles.download}`}
              aria-label={t("photo.download")}
              title={t("photo.download")}
            >
              <Icon name="download" size={18} />
            </a>
            <button
              ref={closeRef}
              type="button"
              className={`${styles.barButton} ${styles.close}`}
              onClick={close}
              autoFocus
            >
              <Icon name="close" size={20} />
              <span className="visually-hidden">{t("photo.close")}</span>
            </button>
          </div>

          {unsaved === photo.url && (
            // The server won't hand the picture over, and the click that asked is
            // too long ago to open a tab: this link opens it with a click of its own.
            <p className={styles.unsaved} role="alert">
              {t("photo.downloadFailed")}{" "}
              <a href={photo.url} target="_blank" rel="noopener">
                {t("photo.openOriginal")}
              </a>
            </p>
          )}

          <div
            ref={frameRef}
            className={styles.frame}
            data-backdrop
            data-zoomed={clipped || undefined}
            onTouchStart={(e) => {
              const frame = e.currentTarget;
              const [first, second] = [e.touches[0], e.touches[1]];
              tap.current = null;
              if (second) {
                // A second finger: a pinch, from the picture as it is now.
                const [a, b] = [
                  fromMiddle(frame, first),
                  fromMiddle(frame, second),
                ];
                const now = zoomNow();
                setOffset(null);
                gesture.current = {
                  kind: "pinch",
                  start: now,
                  middle: middleOf(a, b),
                  distance: distanceOf(a, b),
                  zoom: now,
                };
                return;
              }
              if (!first) return;
              // A pull may go past the frame, even while a zoom eases back.
              if (zoom.scale <= 1 && clipped) setZoomed(null);
              if (
                e.target instanceof Node &&
                pictureRef.current?.contains(e.target)
              )
                tap.current = {
                  x: first.clientX,
                  y: first.clientY,
                  time: e.timeStamp,
                };
              gesture.current =
                zoom.scale > 1
                  ? {
                      kind: "pan",
                      start: zoom,
                      x: first.clientX,
                      y: first.clientY,
                      zoom,
                    }
                  : {
                      kind: "drag",
                      startX: first.clientX,
                      startY: first.clientY,
                      axis: null,
                      dx: 0,
                      dy: 0,
                    };
            }}
            onTouchMove={(e) => {
              const current = gesture.current;
              const [first, second] = [e.touches[0], e.touches[1]];
              if (!current || !first) return;
              // Moved too far to be a tap.
              if (
                tap.current &&
                dragAxis(
                  first.clientX - tap.current.x,
                  first.clientY - tap.current.y,
                )
              )
                tap.current = null;
              if (current.kind === "pinch") {
                if (!second) return;
                const frame = e.currentTarget;
                const [a, b] = [
                  fromMiddle(frame, first),
                  fromMiddle(frame, second),
                ];
                current.zoom = pinchZoom(
                  current.start,
                  current.middle,
                  current.distance,
                  middleOf(a, b),
                  distanceOf(a, b),
                );
                setZoom(current.zoom, true);
              } else if (current.kind === "pan") {
                current.zoom = panZoom(
                  current.start,
                  first.clientX - current.x,
                  first.clientY - current.y,
                  measure(),
                );
                setZoom(current.zoom, true);
              } else {
                moveDrag(current, first);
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
              }
            }}
            onTouchEnd={(e) => {
              const current = gesture.current;
              const before = zoomNow();
              const lifted = e.changedTouches[0];
              if (current?.kind === "drag") {
                // Where the finger lifts counts, even past the last move.
                if (lifted) moveDrag(current, lifted);
                endDrag(current, false);
              } else if (current) {
                // Where the finger lifts counts, even past the last move.
                if (current.kind === "pan" && lifted)
                  current.zoom = panZoom(
                    current.start,
                    lifted.clientX - current.x,
                    lifted.clientY - current.y,
                    measure(),
                  );
                // The picture settles; a finger left on it goes on moving it.
                const settled = settleZoom(current.zoom, measure());
                setZoom(settled, false);
                const rest = e.touches[0];
                gesture.current =
                  rest && settled.scale > 1
                    ? {
                        kind: "pan",
                        start: settled,
                        x: rest.clientX,
                        y: rest.clientY,
                        zoom: settled,
                      }
                    : null;
              }
              const down = tap.current;
              tap.current = null;
              // A tap is short, stays where it landed, and is on the picture.
              // Anything else between two taps keeps them from being a double tap.
              if (
                !down ||
                !lifted ||
                e.timeStamp - down.time > DOUBLE_TAP_TIME ||
                dragAxis(lifted.clientX - down.x, lifted.clientY - down.y)
              ) {
                lastTap.current = null;
                return;
              }
              const up = {
                x: lifted.clientX,
                y: lifted.clientY,
                time: e.timeStamp,
              };
              if (isDoubleTap(lastTap.current, up)) {
                lastTap.current = null;
                setZoom(
                  doubleTapZoom(
                    before,
                    fromMiddle(e.currentTarget, lifted),
                    measure(),
                  ),
                  false,
                );
              } else lastTap.current = up;
            }}
            onTouchCancel={() => {
              const current = gesture.current;
              tap.current = null;
              lastTap.current = null;
              if (current?.kind === "drag") endDrag(current, true);
              else if (current) {
                gesture.current = null;
                setZoom(settleZoom(current.zoom, measure()), false);
              }
            }}
          >
            <Picture
              key={photo.url}
              ref={pictureRef}
              photo={photo}
              transform={transform}
              moving={moving}
              onEased={() => {
                if (!zooming) setZoomed(null);
              }}
            />
            {hasPrevious && (
              <button
                ref={previousRef}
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
                ref={nextRef}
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
            {(about || photo.altText || caption) && (
              <div
                className={styles.caption}
                data-reserve={ownCaptions || undefined}
              >
                {about && (
                  <Author about={about} className={styles.captionAuthor} />
                )}
                {caption ? (
                  <LongText
                    key={caption}
                    text={caption}
                    className={styles.captionText}
                    slot
                  />
                ) : (
                  ownCaptions && (
                    <div
                      className={styles.longText}
                      data-slot
                      aria-hidden="true"
                    />
                  )
                )}
                {photo.altText && (
                  <LongText
                    key={photo.altText}
                    text={photo.altText}
                    className={styles.alt}
                  />
                )}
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
      {"actor" in about.avatar ? (
        <ActorAvatar actor={about.avatar.actor} size={36} className={styles.authorAvatar} />
      ) : (
        <Avatar {...about.avatar} size={36} className={styles.authorAvatar} />
      )}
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

/**
 * Text shown in three lines at most, with a button to read the rest when
 * there is more; the whole of it scrolls if it is taller than its room.
 */
function LongText({
  text,
  className,
  slot,
}: {
  text: string;
  className: string;
  /** A photo's caption, whose room the other photos keep too. */
  slot?: boolean;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLParagraphElement>(null);
  const [long, setLong] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const textId = useId();

  useLayoutEffect(() => {
    const paragraph = ref.current;
    if (!paragraph || expanded) return;
    const measure = () =>
      setLong(paragraph.scrollHeight > paragraph.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(paragraph);
    return () => observer.disconnect();
  }, [expanded]);

  return (
    <div className={styles.longText} data-slot={slot || undefined}>
      <p
        ref={ref}
        id={textId}
        className={className}
        data-expanded={expanded || undefined}
      >
        {text}
      </p>
      {long && (
        <button
          type="button"
          className={styles.more}
          aria-expanded={expanded}
          aria-controls={textId}
          onClick={() => setExpanded((value) => !value)}
        >
          {t(expanded ? "photo.less" : "photo.more")}
        </button>
      )}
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
  transform,
  moving,
  onEased,
  ref,
}: {
  photo: Photo;
  /** Where a drag or a zoom has put it. */
  transform?: string;
  /** Under a finger now: it follows at once, with no easing. */
  moving: boolean;
  /** It has eased to where `transform` puts it, or stopped easing. */
  onEased: () => void;
  ref: Ref<HTMLDivElement>;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<"loading" | "loaded" | "failed">(
    "loading",
  );
  const [attempt, setAttempt] = useState(0);
  const sized = Boolean(photo.width && photo.height);
  const style = {
    ...(sized && { "--ratio": `${photo.width} / ${photo.height}` }),
    ...(transform && { transform }),
  } as CSSProperties;
  return (
    <>
      <div
        ref={ref}
        className={styles.picture}
        data-sized={sized}
        data-dragging={moving}
        style={style}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget && e.propertyName === "transform")
            onEased();
        }}
        onTransitionCancel={(e) => {
          if (e.target === e.currentTarget && e.propertyName === "transform")
            onEased();
        }}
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

/** Moves a drag to where the finger is, and picks its axis once it can. */
function moveDrag(current: Drag, touch: { clientX: number; clientY: number }) {
  current.dx = touch.clientX - current.startX;
  current.dy = touch.clientY - current.startY;
  current.axis ??= dragAxis(current.dx, current.dy);
}

/** The frame, and the picture in it at its whole size: its box, before any zoom. */
function boundsOf(frame: HTMLElement | null, picture: HTMLElement | null): Bounds {
  return {
    frame: { width: frame?.clientWidth ?? 0, height: frame?.clientHeight ?? 0 },
    picture: {
      width: picture?.offsetWidth ?? 0,
      height: picture?.offsetHeight ?? 0,
    },
  };
}

function sizeOf(element: HTMLElement): string {
  return `${element.clientWidth}×${element.clientHeight}`;
}

/** Where a finger is, from the middle of the frame: where the picture's middle is, unmoved. */
function fromMiddle(
  frame: Element,
  touch: { clientX: number; clientY: number },
): Point {
  const box = frame.getBoundingClientRect();
  return {
    x: touch.clientX - box.left - box.width / 2,
    y: touch.clientY - box.top - box.height / 2,
  };
}

function middleOf(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function distanceOf(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function isSameOrigin(url: string): boolean {
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Saves a picture from another server. False when that server won't hand it
 * over (no CORS, an error): the viewer then offers a link to open it.
 */
async function downloadFrom(url: string): Promise<boolean> {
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
    return true;
  } catch {
    return false;
  }
}
