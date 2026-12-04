import { describe, it, expect, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: unknown }) => createElement('a', { href }, children as never),
}))

import NetworkStatusSettingsCard from '@/components/admin/NetworkStatusSettingsCard'
import { defaultNavbarConfig, type NavbarConfig } from '@/lib/navbar-config'

/** The card as the server first draws it (before the browser's own timezone list is added). */
function draw(statusTimezone: unknown): string {
  const config = { ...defaultNavbarConfig, statusEnabled: true, statusTimezone } as unknown as NavbarConfig
  return renderToStaticMarkup(createElement(NetworkStatusSettingsCard, { config, setField: () => undefined, onFeedUrlEdited: () => undefined }))
}

const timezoneSelect = (html: string) => /<select[^>]*id="statusTimezone"[^>]*>(.*?)<\/select>/.exec(html)?.[1] ?? ''

describe('Network status settings — the site timezone list', () => {
  it('shows a saved timezone as the chosen one', () => {
    const options = timezoneSelect(draw('Africa/Johannesburg'))
    expect(options).toContain('<option value="UTC">UTC</option>')
    expect(options).toContain('<option value="Africa/Johannesburg" selected="">Africa/Johannesburg</option>')
  })

  it('shows a saved value that is not a known timezone as it is, never as UTC', () => {
    const options = timezoneSelect(draw('Nowhere/Land'))
    expect(options).toContain('<option value="Nowhere/Land" selected="">Nowhere/Land</option>')
    expect(options).toContain('<option value="UTC">UTC</option>')
  })

  it.each([undefined, '', 42, null])('shows UTC when nothing usable is saved (%j)', (saved) => {
    expect(timezoneSelect(draw(saved))).toBe('<option value="UTC" selected="">UTC</option>')
  })

  it('says that automatic incidents keep the date the feed sent', () => {
    expect(draw('UTC')).toContain('Automatically detected incidents keep the date sent by the status feed, so choose the timezone the feed uses.')
  })
})
