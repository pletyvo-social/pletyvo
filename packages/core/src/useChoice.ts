import { useEffect, useState } from 'react'
import { type ChoiceSync, createChoiceSync, type Rules } from './choiceSync'

type Listener<View> = (view: View, failed: boolean) => void

/** One post's or comment's sync, with the cards showing it right now. */
type Entry<View, Choice> = {
  sync: ChoiceSync<View, Choice>
  failed: boolean
  listeners: Set<Listener<View>>
  /** What those cards were given to show. */
  reads: Set<View>
}

type Kind<View, Choice> = Rules<View, Choice> & {
  /** Sends the choice for a post or a comment, by its id; as in `createChoiceSync`. */
  send: (id: string, choice: Choice) => Promise<View | void>
}

/**
 * Makes the hook for one kind of choice. It gets an id and what was `read` of
 * it, as the same object until it is read again. It shows a choice at once,
 * sends it in the background and goes back if the server says no; `failed`
 * then stays set until the next choice.
 */
export function choiceHook<View extends object, Choice>({ send, ...rules }: Kind<View, Choice>) {
  /*
   * One sync per post or comment, shared by every card showing it and kept
   * while a request is on its way. A card that is hidden and shown again
   * (the feed filters) picks up the same queue, so an old request can't
   * overwrite what the viewer did since. Dropped once idle and unwatched.
   */
  const entries = new Map<string, Entry<View, Choice>>()
  /**
   * What became of what was read, once someone chose: a card that is drawn
   * again from the same post, as a long list does with its rows, goes on from
   * there.
   */
  const became = new WeakMap<View, View>()
  const newest = (read: View) => became.get(read) ?? read

  function entryOf(id: string, read: View): Entry<View, Choice> {
    const known = entries.get(id)
    if (known) return known
    const tell = (view: View) => {
      entry.reads.forEach((each) => became.set(each, view))
      entry.listeners.forEach((listener) => listener(view, entry.failed))
    }
    const entry: Entry<View, Choice> = {
      failed: false,
      listeners: new Set(),
      reads: new Set(),
      sync: createChoiceSync({
        ...rules,
        initial: newest(read),
        send: (choice) => send(id, choice),
        onChange: tell,
        onError: () => {
          entry.failed = true
          tell(entry.sync.view)
        },
        onSettled: () => release(id, entry),
      }),
    }
    entries.set(id, entry)
    return entry
  }

  function release(id: string, entry: Entry<View, Choice>) {
    if (entry.listeners.size === 0 && !entry.sync.busy && entries.get(id) === entry) entries.delete(id)
  }

  return function useChoice(id: string, read: View) {
    // What a request still on its way has shown wins over what was read.
    const start = (): View => {
      const entry = entries.get(id)
      return entry?.sync.busy ? entry.sync.view : newest(read)
    }
    const [view, setView] = useState(start)
    const [failed, setFailed] = useState(false)
    const [seen, setSeen] = useState({ id, read })

    // Another post or comment starts over, and one that was read again shows that (React redoes this render at once).
    if (seen.id !== id || seen.read !== read) {
      setSeen({ id, read })
      setView(start())
      setFailed(entries.get(id)?.failed ?? false)
    }

    useEffect(() => {
      const entry = entryOf(id, read)
      // What an old post's requests still report is dropped: it is unwatched below.
      const listener: Listener<View> = (next, bad) => {
        setView(next)
        setFailed(bad)
      }
      entry.listeners.add(listener)
      listener(entry.sync.view, entry.failed)
      return () => {
        entry.listeners.delete(listener)
        release(id, entry)
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id])

    useEffect(() => {
      const entry = entryOf(id, read)
      entry.reads.add(read)
      entry.sync.learn(newest(read))
    }, [id, read])

    return {
      view,
      failed,
      want(choice: Choice) {
        const entry = entryOf(id, read)
        entry.failed = false
        setFailed(false)
        entry.sync.want(choice)
      },
    }
  }
}
