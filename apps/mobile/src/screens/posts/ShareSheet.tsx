import { ApiError, errorText } from '@pletyvo/api-client/api'
import { POST_LIMITS, sharePost } from '@pletyvo/core/posts'
import type { Post, PostVisibility } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { Button } from '../../ui/Button'
import { Sheet } from '../../ui/Sheet'
import { LiveText, Text } from '../../ui/Text'
import { TextField } from '../../ui/TextField'
import { AudienceChoice } from './Audience'
import { SharedEmbed } from './SharedEmbed'

type Props = {
  /** For a share, the server shares what that shares. */
  post: Post
  open: boolean
  onClose: () => void
  /** It is on the person's wall: the new post. */
  onShared: (share: Post) => void
}

/** Shares a post on the own wall: with a few words or without, for whom one chooses. */
export function ShareSheet({ post, open, onClose, onShared }: Props) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const [visibility, setVisibility] = useState<PostVisibility>('public')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function share() {
    setBusy(true)
    setError('')
    try {
      const shared = await sharePost(post.id, { content: text.trim() || null, visibility })
      onClose()
      onShared(shared)
    } catch (failure) {
      // The server's words name one reason only; the post may also share one that is gone.
      setError(failure instanceof ApiError && failure.code === 'NOT_SHAREABLE' ? t('share.notShareable') : errorText(failure))
    }
    setBusy(false)
  }

  return (
    <Sheet
      title={t('share.title')}
      open={open}
      busy={busy}
      onClose={onClose}
      onClosed={() => {
        setText('')
        setVisibility('public')
        setError('')
      }}
      foot={
        <>
          {error !== '' && (
            <LiveText size="small" weight="strong" tone="like">
              {error}
            </LiveText>
          )}
          <Button busy={busy} onPress={() => void share()}>
            {t('share.submit')}
          </Button>
        </>
      }
    >
      <TextField
        label={t('share.textLabel')}
        placeholder={t('share.textPlaceholder')}
        value={text}
        onChangeText={setText}
        maxLength={POST_LIMITS.text}
        multiline
        most={150}
        editable={!busy}
      />
      <SharedEmbed post={post.share ? post.share.post : post} preview />
      <View>
        <Text size="small" weight="strong">
          {t('phone.audience')}
        </Text>
        <AudienceChoice place="ownWall" value={visibility} onChange={setVisibility} disabled={busy} />
      </View>
    </Sheet>
  )
}
