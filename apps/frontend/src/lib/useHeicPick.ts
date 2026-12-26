import { useEffect, useRef, useState } from 'react'
import { isHeic, readHeic } from './heic'

/**
 * For forms with one picture in each place (`avatar`, `cover`): hands over
 * the picked file at once, or, for a HEIC, its JPEG once it is ready (null
 * when it can't be read). Only the last pick for a place is handed over,
 * and none after `cancel` or once the form is gone. While `reading`, the
 * form must not be sent: a picture is still to come.
 */
export function useHeicPick<Place extends string>() {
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
    if (!isHeic(file)) return done(file)
    const turn = Symbol(place)
    latest.current.set(place, turn)
    setReading((all) => [...all, place])
    void readHeic(file).then((jpeg) => {
      if (latest.current.get(place) !== turn) return
      cancel(place)
      done(jpeg)
    })
  }

  return { reading: reading.length > 0, read, cancel }
}
