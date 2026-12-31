import { waitFor } from '@testing-library/react-native'
import { goBack, header, openApp, page, press } from '../../test/app'
import { instanceAt, serve } from '../../test/server'

describe('the page with the rules', () => {
  it('shows them numbered, with whose they are', async () => {
    serve({ 'GET /instance': instanceAt('pletyvo.net.ua', { rules: ['Be kind', 'No spam'] }) })
    const app = await openApp()
    await page().findByLabelText('Email')

    await press('Server rules')

    expect(app.path()).toBe('/rules')
    expect(header().title).toBe('Server rules')
    expect(page().getByText('of pletyvo.net.ua')).toBeOnTheScreen()
    expect(page().getByText('Be kind')).toBeOnTheScreen()
    expect(page().getByText('2.')).toBeOnTheScreen()
    await goBack()
    await waitFor(() => expect(app.path()).toBe('/login'))
  })

  it('isn’t linked to where there are none', async () => {
    serve()
    await openApp()
    await page().findByLabelText('Email')

    expect(page().queryByRole('button', { name: 'Server rules' })).toBeNull()
  })
})
