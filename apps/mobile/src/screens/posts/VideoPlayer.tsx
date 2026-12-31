import { useEventListener } from 'expo'
import { Image } from 'expo-image'
import { useIsFocused } from 'expo-router'
import { useVideoPlayer, VideoView } from 'expo-video'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { StyleSheet, useWindowDimensions, View, type ViewInstance } from 'react-native'
import { PlayButton } from './PlayButton'

type Props = {
  address: string
  /** The address of its picture. */
  picture: string
  /** Which of the post's videos it is: "Play video 1 of 2". */
  name: string
  /** What is said of the video, for a screen reader. */
  about?: string
  onFail: () => void
}

/** Stops the video that plays: one that starts stops the one before it. */
let stop: (() => void) | null = null

/** How often a video looks whether it is still on the screen, in milliseconds. */
const LOOK = 500

/**
 * Plays a video at once, in the place of its picture, with the phone's own buttons. It stops once it can't be seen. When it
 * has stopped by itself or has ended, it has our button over it again: the phone's own are hidden then, and what is left
 * would look like a photo.
 */
export function VideoPlayer({ address, picture, name, about, onFail }: Props) {
  const player = useVideoPlayer(address, (made) => made.play())
  const [stands, setStands] = useState<'no' | 'stopped' | 'ended'>('no')
  const [whole, setWhole] = useState(false)
  const box = useRef<ViewInstance>(null)
  const { height } = useWindowDimensions()
  const inView = useIsFocused()

  const hold = useCallback(() => {
    player.pause()
    setStands((now) => (now === 'ended' ? now : 'stopped'))
  }, [player])

  const started = () => {
    if (stop !== hold) stop?.()
    stop = hold
  }
  useEventListener(player, 'playingChange', ({ isPlaying }) => {
    if (!isPlaying) return
    setStands('no')
    started()
  })
  useEventListener(player, 'playToEnd', () => setStands('ended'))
  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'error') onFail()
  })
  // It has started by itself, before anything listened to it.
  const mounted = useEffectEvent(started)
  useEffect(() => {
    mounted()
    return () => {
      if (stop === hold) stop = null
    }
  }, [hold])

  // Another page is over it, or another tab is in view.
  if (!inView && stands === 'no') setStands('stopped')
  useEffect(() => {
    if (!inView) player.pause()
  }, [inView, player])

  useEffect(() => {
    // In full screen it is seen, wherever the page under it is.
    if (stands !== 'no' || whole) return
    const timer = setInterval(() => {
      box.current?.measureInWindow((_x, y, _width, tall) => {
        if (y + tall <= 0 || y >= height) hold()
      })
    }, LOOK)
    return () => clearInterval(timer)
  }, [stands, whole, hold, height])

  /** The phone's own buttons are there. In full screen they stay, since the way out is among them. */
  const own = stands === 'no' || whole
  return (
    <View ref={box} collapsable={false} style={StyleSheet.absoluteFill}>
      <VideoView
        player={player}
        nativeControls={own}
        allowsVideoFrameAnalysis={own}
        // Of Android's: there is no video before or after this one.
        buttonOptions={{ showPrevious: false, showNext: false }}
        contentFit="contain"
        accessibilityLabel={about}
        onFullscreenEnter={() => setWhole(true)}
        onFullscreenExit={() => {
          setWhole(false)
          if (!player.playing && stands === 'no') setStands('stopped')
        }}
        style={StyleSheet.absoluteFill}
      />
      {/* After full screen Android has nothing left to show of a video that has ended. */}
      {stands === 'ended' && !whole && (
        <Image testID="video picture" source={{ uri: picture }} contentFit="contain" style={StyleSheet.absoluteFill} />
      )}
      {stands !== 'no' && (
        <PlayButton name={name} about={about} onPress={() => (stands === 'ended' ? player.replay() : player.play())} />
      )}
    </View>
  )
}
