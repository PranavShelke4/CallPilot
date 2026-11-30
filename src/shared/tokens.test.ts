import { describe, expect, it } from 'vitest'
import { fontScale, palettes, renderTokensCss, themeVariables } from './tokens'

describe('design tokens', () => {
  it('src/renderer/ui/tokens.css is generated from tokens.ts (run `npm run tokens`)', async () => {
    await expect(renderTokensCss()).toMatchFileSnapshot('../renderer/ui/tokens.css')
  })

  it('every theme defines every colour role', () => {
    expect(Object.keys(palettes.light).sort()).toEqual(Object.keys(palettes.dark).sort())
    expect(Object.keys(themeVariables('light')).sort()).toEqual(
      Object.keys(themeVariables('dark')).sort()
    )
  })

  it('scales type with the overlay font size, within limits', () => {
    expect(fontScale(14)).toBe(1)
    expect(fontScale(16)).toBeCloseTo(1.143, 3)
    expect(fontScale(40)).toBeCloseTo(22 / 14, 3)
    expect(fontScale(4)).toBeCloseTo(13 / 14, 3)
  })
})
