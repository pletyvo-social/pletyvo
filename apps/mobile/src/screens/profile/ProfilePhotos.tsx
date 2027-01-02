import { errorText } from '@pletyvo/api-client/api'
import { albumTiles, PROFILE_ALBUMS } from '@pletyvo/core/profilePage'
import { useResource } from '@pletyvo/core/useResource'
import type { AlbumList } from '@pletyvo/types'
import { useEffect, useEffectEvent, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { View } from 'react-native'
import { open } from '../../shell/open'
import { useColumns } from '../../theme/growth'
import { space } from '../../theme/sizes'
import { themed } from '../../theme/themed'
import { Button } from '../../ui/Button'
import { Card, CardTitle } from '../../ui/Card'
import { Grid } from '../../ui/Grid'
import { LiveText } from '../../ui/Text'
import { AlbumTile, AlbumTilePlaceholder } from './AlbumTile'

type Props = {
  /** As in the path of the API. */
  who: string
  /** The page of all their photos. */
  to: string
  count: number
  /** Changes when their photos do, or when the page is read again: then the albums are too. */
  version: number
}

/** The first few albums, and those of posts when there's room. It is there only when there are photos, and in its shape while they load. */
export function ProfilePhotos({ who, to, count, version }: Props) {
  const { t } = useTranslation()
  const styles = useStyles()
  const columns = useColumns(PROFILE_ALBUMS)
  const { loaded, retry, refresh } = useResource<AlbumList>(`/profiles/${who}/albums`)
  const again = useEffectEvent(() => void refresh())
  const seen = useRef(version)
  useEffect(() => {
    if (seen.current === version) return
    seen.current = version
    again()
  }, [version])

  return (
    <Card>
      <View style={styles.head}>
        <CardTitle>{t('albums.title')}</CardTitle>
        <Button variant="quiet" flush size="sm" accessibilityRole="link" onPress={() => open(to)}>
          {t('albums.all', { count })}
        </Button>
      </View>
      {loaded.status === 'failed' ? (
        <>
          <LiveText size="small" tone="muted">
            {errorText(loaded.error)}
          </LiveText>
          <Button variant="secondary" size="sm" onPress={retry} style={styles.retry}>
            {t('app.retry')}
          </Button>
        </>
      ) : (
        <Grid columns={columns} gap={space[2]}>
          {loaded.status === 'ready'
            ? albumTiles(loaded.data, to).map((tile) => (
                <AlbumTile
                  key={tile.key}
                  to={tile.to}
                  title={tile.title ?? t('albums.fromPosts.title')}
                  detail={t('albums.photos', { count: tile.count })}
                  previews={tile.previews}
                />
              ))
            : Array.from({ length: PROFILE_ALBUMS }, (_, n) => <AlbumTilePlaceholder key={n} />)}
        </Grid>
      )}
    </Card>
  )
}

const useStyles = themed(() => ({
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: space[3] },
  retry: { alignSelf: 'flex-start' },
}))
