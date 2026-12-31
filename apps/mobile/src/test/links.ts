/** Told of each link that comes while the app runs. */
let mockHeard: (link: { url: string }) => unknown = () => undefined

/** Instead of what the router's test tools put here (jest-resolver.js): the links of a phone. */
jest.mock('expo-linking', () => ({
  ...jest.requireActual<typeof import('expo-linking')>('expo-linking'),
  createURL: (path: string) => `pletyvo://${path}`,
  resolveScheme: () => 'pletyvo',
  addEventListener: (_: string, listener: typeof mockHeard) => {
    mockHeard = listener
    return { remove: () => undefined }
  },
}))

/** A link from another app comes. */
export const arrive = (url: string) => mockHeard({ url })
