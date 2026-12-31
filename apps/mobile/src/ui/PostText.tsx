import { linkTarget, type LinkTarget } from '@pletyvo/core/linkTarget'
import { parsePost, type PostParagraph } from '@pletyvo/core/postText'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { openLink } from '../shell/open'
import { LinkSheet } from './LinkSheet'
import { Text } from './Text'

/**
 * How long a finger holds a link until that shows its address, in ms: a
 * little less than until the phone offers to copy the paragraph around it
 * (400 on Android, 500 on an iPhone).
 */
const HOLD = 350

type Props = {
  /** A post's `content`: the server's HTML. */
  content: string
  /** Only so many lines, where there is no room for more. */
  lines?: number
}

/**
 * The words of a post or a comment, as the phone's own text: paragraphs, line
 * breaks and links, and nothing else of the HTML they come in. A link opens at
 * once if its words say where it leads. Held, or with misleading words, it
 * shows its address first.
 */
export function PostText({ content, lines }: Props) {
  const paragraphs = useMemo(() => parsePost(content), [content])
  const [asked, setAsked] = useState<LinkTarget | null>(null)
  if (paragraphs.length === 0) return null

  return (
    <>
      {lines ? (
        <Text testID="paragraph" numberOfLines={lines}>
          {paragraphs.map((pieces, index) => (
            <Fragment key={index}>
              {index > 0 && '\n'}
              <Pieces of={pieces} onAsk={setAsked} />
            </Fragment>
          ))}
        </Text>
      ) : (
        <View style={styles.paragraphs}>
          {paragraphs.map((pieces, index) => (
            // Held, it offers to be copied, but not on top of the address that a held link shows. This mustn't
            // change while a finger is on a link: React Native then makes the paragraph anew, and the tap is lost.
            <Text key={index} testID="paragraph" selectable={!asked}>
              <Pieces of={pieces} onAsk={setAsked} />
            </Text>
          ))}
        </View>
      )}
      <LinkSheet link={asked} onClose={() => setAsked(null)} />
    </>
  )
}

type PiecesProps = {
  of: PostParagraph
  /** Shows where a link leads. */
  onAsk: (link: LinkTarget) => void
}

const Pieces = ({ of: pieces, onAsk }: PiecesProps) =>
  pieces.map((piece, index) => {
    if (piece === 'break') return '\n'
    const link = piece.href ? linkTarget(piece.text, piece.href) : null
    return link ? <Link key={index} to={link} words={piece.text} onAsk={onAsk} /> : piece.text
  })

type LinkProps = Pick<PiecesProps, 'onAsk'> & { to: LinkTarget; words: string }

function Link({ to, words, onAsk }: LinkProps) {
  const holding = useRef<ReturnType<typeof setTimeout>>(undefined)
  const held = useRef(false)
  useEffect(() => () => clearTimeout(holding.current), [])
  return (
    <Text
      accessibilityRole="link"
      tone="link"
      style={styles.link}
      onPressIn={() => {
        held.current = false
        holding.current = setTimeout(() => {
          held.current = true
          onAsk(to)
        }, HOLD)
      }}
      onPressOut={() => clearTimeout(holding.current)}
      onPress={() => {
        if (held.current) return
        if (to.ask) onAsk(to)
        else openLink(to.address)
      }}
    >
      {words}
    </Text>
  )
}

const styles = StyleSheet.create({
  paragraphs: { gap: 9 },
  link: { textDecorationLine: 'underline' },
})
