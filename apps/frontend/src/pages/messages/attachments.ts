import { type RefObject, useEffect, useState } from 'react'
import type { MessageAttachment } from '../../lib/messages/api'
import { attachmentBlob } from '../../lib/messages/attachmentCache'
import type { FileRef } from '../../lib/messages/files'
import { readVideo, type VideoFacts } from '../../lib/messages/video'

/** Saves `blob` as `name` on the device. */
export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** An object URL of `blob` while the component shows it. */
export function useObjectUrl(blob: Blob | null): string | null {
  const [made, setMade] = useState<{ blob: Blob; url: string } | null>(null)
  useEffect(() => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    // Set once the URL exists: it's made outside React, then given to it.
    queueMicrotask(() => setMade({ blob, url }))
    return () => {
      URL.revokeObjectURL(url)
      // The same blob may come back (scrolled away from, and to): not with this URL.
      setMade(null)
    }
  }, [blob])
  return made && made.blob === blob ? made.url : null
}

/**
 * Gives `video` what it plays by hand, not as an attribute: taken back before
 * the URL goes, and the browser frees what it decoded.
 */
export function useSource(video: RefObject<HTMLVideoElement | null>, url: string | null) {
  useEffect(() => {
    const element = video.current
    if (!element || !url) return
    element.setAttribute('src', url)
    return () => {
      element.removeAttribute('src')
      element.load()
    }
  }, [video, url])
}

/**
 * A file of a message, downloaded and decrypted once `wanted`, and let go of
 * when it isn't any more. `progress`: how much of it came, 0 to 1. One that
 * failed is asked for again when it is wanted anew, or the network is back.
 */
export function useAttachment(chatPath: string, file: MessageAttachment | undefined, ref: FileRef | undefined, wanted = true) {
  const [blob, setBlob] = useState<Blob | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [progress, setProgress] = useState(0)
  const [attempt, setAttempt] = useState(0)
  // Let go of, so that the cache can be, too.
  if (!wanted && blob) setBlob(null)

  useEffect(() => {
    if (!wanted || !file || !ref) return
    let live = true
    attachmentBlob(chatPath, file, ref, (fraction) => live && setProgress(fraction)).then(
      (whole) => {
        if (!live) return
        setBlob(whole)
        setError(null)
      },
      (cause: unknown) => live && setError(cause),
    )
    return () => {
      live = false
    }
  }, [chatPath, file, ref, wanted, attempt])

  const failed = wanted && error !== null
  useEffect(() => {
    if (!failed) return
    const again = () => setAttempt((n) => n + 1)
    window.addEventListener('online', again)
    return () => window.removeEventListener('online', again)
  }, [failed])

  return {
    blob: wanted ? blob : null,
    error,
    progress,
    retry() {
      setError(null)
      setProgress(0)
      setAttempt((n) => n + 1)
    },
  }
}

/** What this device knows of its own video, once read. */
export function useFacts(file: File): VideoFacts | null {
  const [facts, setFacts] = useState<VideoFacts | null>(null)
  useEffect(() => {
    let live = true
    void readVideo(file).then((read) => live && setFacts(read))
    return () => {
      live = false
    }
  }, [file])
  return facts
}

/** Whether `ref` is in the thread's view: `near` it, to be loaded, and `seen`, at least half of it. */
export function useInView(ref: RefObject<HTMLElement | null>): { near: boolean; seen: boolean } {
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')
  const [seen, setSeen] = useState(near)
  useEffect(() => {
    const element = ref.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const root = element.closest('[data-scroller]')
    const watch = (set: (is: boolean) => void, options: { rootMargin?: string; threshold?: number }) => {
      const observer = new IntersectionObserver(
        (entries) => {
          const { isIntersecting, intersectionRatio } = entries.at(-1)!
          // Some browsers call one intersecting with less of it in view than the threshold.
          set(isIntersecting && intersectionRatio >= (options.threshold ?? 0))
        },
        { root, ...options },
      )
      observer.observe(element)
      return observer
    }
    const observers = [watch(setNear, { rootMargin: '300px 0px' }), watch(setSeen, { threshold: 0.5 })]
    return () => observers.forEach((observer) => observer.disconnect())
  }, [ref])
  return { near, seen }
}
