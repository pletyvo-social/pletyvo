import { describe, expect, it } from 'vitest'
import i18n from '../../i18n'
import { noFilesText } from './errors'

describe('noFilesText', () => {
  it('takes files in a chat, and says why not in a request either way', async () => {
    await i18n.changeLanguage('en')
    expect(noFilesText('accepted')).toBeUndefined()
    expect(noFilesText('request_sent')).toBe('Files can be sent once they accept.')
    // The server takes files from neither of the two until it is accepted.
    expect(noFilesText('request_received')).toBe('Files can be sent once you answer or accept the request.')
    expect(noFilesText('declined')).toBe('Files can be sent once you answer or accept the request.')
  })
})
