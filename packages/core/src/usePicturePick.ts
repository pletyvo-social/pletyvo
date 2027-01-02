import { useEffect, useRef, useState } from 'react'
import type { DraftDevice } from './drafts/draftFiles'

/**
 * For forms with one picture in each place (`avatar`, `cover`): hands over
 * the picked file at once, or, for one that only the device reads (HEIC), its
 * JPEG once it is ready (null when it can't be read). Only the last pick for a
 * place is handed over, and none after `cancel` or once the form is gone.
 * While `reading`, the form must not be sent: a picture is still to come.
 */
export function usePicturePick<Place extends string>({ isForeign, toJpeg }: Pick<DraftDevice, 'isForeign' | 'toJpeg'>) {
  const latest = useRef(new Map<Place, symbol>())
  const [reading, setReading] = useState<readonly Place[]>([])

  useEffect(() => {
    const turns = latest.current
    return () => turns.clear()
  }, [])

  function cancel(place: Place) {
    latest.current.delete(place)
    setReading((all) => (all.includes(place) ? all.filter((p) => p !== place) : all))
  }

  function read(place: Place, file: File, done: (file: File | null) => void) {
    cancel(place)
    if (!isForeign(file)) return done(file)
    const turn = Symbol(place)
    latest.current.set(place, turn)
    setReading((all) => [...all, place])
    void toJpeg(file).then((jpeg) => {
      if (latest.current.get(place) !== turn) return
      cancel(place)
      done(jpeg)
    })
  }

  return { reading: reading.length > 0, read, cancel }
}
