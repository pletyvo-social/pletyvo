import { Card } from './Card'
import { Screen } from './Screen'
import { Text } from './Text'

/** A page about something that isn't there, or not for this person: in these words. */
export function NotThere({ children }: { children: string }) {
  return (
    <Screen>
      <Card>
        <Text>{children}</Text>
      </Card>
    </Screen>
  )
}
