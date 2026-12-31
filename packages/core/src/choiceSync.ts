/**
 * What one person has chosen for a post or a comment (to like it, an emoji),
 * kept in step with the server. The screen shows the choice at once; requests
 * go one at a time, so choosing again while one is on its way never starts a
 * second. Only the last choice is sent, and nothing is sent when the server
 * already has it.
 */
export type ChoiceSync<View, Choice> = {
  /** What to show now: the server's last answer with the person's choice in it. */
  readonly view: View
  want(choice: Choice): void
  /** A request is on its way or still to be sent. */
  readonly busy: boolean
  /** What the server says now, as it was read elsewhere. The answer to a request on its way will say more. */
  learn(view: View): void
}

/** How a kind of choice counts. */
export type Rules<View, Choice> = {
  /** The person's own choice in it. */
  choiceIn: (view: View) => Choice
  /** The same with this choice as the person's. */
  withChoice: (view: View, choice: Choice) => View
}

type Options<View, Choice> = Rules<View, Choice> & {
  initial: View
  /** Sends the choice; answers with what the server has now, or with nothing when it doesn't know all of that. */
  send: (choice: Choice) => Promise<View | void>
  /** The `view` changed. */
  onChange: (view: View) => void
  /** A request failed; `view` is back to the server's last known state. */
  onError: () => void
  /** Nothing is on its way any more (after the last `onChange` or `onError`). */
  onSettled?: () => void
}

export function createChoiceSync<View, Choice>({
  initial,
  choiceIn,
  withChoice,
  send,
  onChange,
  onError,
  onSettled,
}: Options<View, Choice>): ChoiceSync<View, Choice> {
  let server = initial
  /** The choice that the server holds: what was last sent and taken. */
  let held = choiceIn(initial)
  let wanted = held
  let running = false

  const show = () => (wanted === choiceIn(server) ? server : withChoice(server, wanted))

  async function run() {
    running = true
    try {
      while (wanted !== held) {
        const target = wanted
        const answer = await send(target)
        // Without counts in the answer, the sent state is the server's now.
        server = answer ?? withChoice(server, target)
        held = target
        onChange(show())
      }
    } catch {
      wanted = held
      running = false
      onChange(show())
      onError()
      onSettled?.()
      return
    }
    running = false
    onSettled?.()
  }

  return {
    get view() {
      return show()
    },
    get busy() {
      return running
    },
    want(choice) {
      wanted = choice
      onChange(show())
      if (!running) void run()
    },
    learn(view) {
      if (running || view === server) return
      server = view
      held = wanted = choiceIn(view)
      onChange(view)
    },
  }
}
