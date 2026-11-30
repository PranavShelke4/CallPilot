/**
 * Design tokens: the single source of truth for colours, radii, shadows, blur and type.
 *
 * They reach the UI as CSS variables (`--cp-*`, generated into src/renderer/ui/tokens.css by
 * `npm run tokens`, checked by a test) which Tailwind maps to utilities in
 * src/renderer/ui/theme.css: `bg-glass`, `text-fg`, `rounded-panel`, `shadow-glass`,
 * `backdrop-blur-glass`, `text-body`, ...
 *
 * Dark is the overlay's default look: soft dark glass, white medium text, light-grey keycaps,
 * a red End button. Light is the same system on a light background.
 */

export const THEMES = ['dark', 'light'] as const
export type ThemeName = (typeof THEMES)[number]
/** The setting: follow the OS, or force one. */
export type ThemeSetting = 'system' | ThemeName

/** Colour roles. Every theme defines every role. */
export interface Palette {
  /** Window / page background behind glass. */
  bg: string
  /** Glass panel fill (translucent). */
  glass: string
  /** Stronger glass for popovers, toasts, tooltips. */
  glassStrong: string
  /** Hairline border on glass. */
  glassBorder: string
  /** Opaque card surface. */
  surface: string
  /** Hover / pressed fill on top of glass or surface. */
  hover: string
  /** Main text. */
  fg: string
  /** Secondary text. */
  muted: string
  /** Disabled / placeholder text. */
  subtle: string
  /** Keycap box and its text. */
  keycap: string
  keycapFg: string
  keycapBorder: string
  /** Primary action (pills, toggles, focus ring). */
  accent: string
  accentFg: string
  /** Destructive (End button, delete). */
  danger: string
  dangerHover: string
  dangerFg: string
  success: string
  warning: string
  /** Jargon / highlighted word chips. */
  jargon: string
  jargonFg: string
  /** Focus ring. */
  ring: string
}

export const palettes: Record<ThemeName, Palette> = {
  dark: {
    bg: '#0b0c0f',
    glass: 'rgba(24, 25, 30, 0.72)',
    glassStrong: 'rgba(32, 33, 40, 0.92)',
    glassBorder: 'rgba(255, 255, 255, 0.09)',
    surface: '#1c1d23',
    hover: 'rgba(255, 255, 255, 0.08)',
    fg: '#f5f6f8',
    muted: '#a4a7b0',
    subtle: '#6b6e78',
    keycap: 'rgba(235, 237, 242, 0.16)',
    keycapFg: '#e9ebf0',
    keycapBorder: 'rgba(255, 255, 255, 0.14)',
    accent: '#5b8cff',
    accentFg: '#ffffff',
    danger: '#e5484d',
    dangerHover: '#f2555a',
    dangerFg: '#ffffff',
    success: '#3dd68c',
    warning: '#f5b445',
    jargon: 'rgba(91, 140, 255, 0.18)',
    jargonFg: '#b9ccff',
    ring: 'rgba(91, 140, 255, 0.6)'
  },
  light: {
    bg: '#f3f4f7',
    glass: 'rgba(255, 255, 255, 0.72)',
    glassStrong: 'rgba(255, 255, 255, 0.94)',
    glassBorder: 'rgba(15, 18, 30, 0.08)',
    surface: '#ffffff',
    hover: 'rgba(15, 18, 30, 0.06)',
    fg: '#15171c',
    muted: '#5c616d',
    subtle: '#9196a1',
    keycap: 'rgba(15, 18, 30, 0.06)',
    keycapFg: '#30343d',
    keycapBorder: 'rgba(15, 18, 30, 0.12)',
    accent: '#3d6ff5',
    accentFg: '#ffffff',
    danger: '#dc3e42',
    dangerHover: '#c9363a',
    dangerFg: '#ffffff',
    success: '#1f9d63',
    warning: '#c98510',
    jargon: 'rgba(61, 111, 245, 0.12)',
    jargonFg: '#2f58c8',
    ring: 'rgba(61, 111, 245, 0.5)'
  }
}

/** Corner radii, px: keycaps and small controls up to 12–18 for cards and glass panels. */
export const radii = { key: 6, control: 10, card: 12, pop: 14, panel: 18, pill: 999 } as const

/** Shadows per theme. */
export const shadows: Record<ThemeName, { glass: string; pop: string; key: string }> = {
  dark: {
    glass: '0 12px 40px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.06)',
    pop: '0 8px 24px rgba(0, 0, 0, 0.5)',
    key: 'inset 0 -1px 0 rgba(0, 0, 0, 0.35)'
  },
  light: {
    glass: '0 12px 40px rgba(20, 24, 40, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.8)',
    pop: '0 8px 24px rgba(20, 24, 40, 0.16)',
    key: 'inset 0 -1px 0 rgba(15, 18, 30, 0.12)'
  }
}

/** Backdrop blur, px. */
export const blur = { glass: 24, strong: 36 } as const

/** Type scale, px, at the default size. Scaled by the overlay font size setting (see below). */
export const fontSizes = {
  caption: 11,
  label: 12,
  body: 14,
  title: 16,
  heading: 20
} as const

export const fontFamily =
  "'Inter Variable', Inter, 'Segoe UI Variable', 'Segoe UI', system-ui, -apple-system, sans-serif"
export const fontWeights = { regular: 400, medium: 500, semibold: 600 } as const

/** Overlay font size setting, px (the size of `text-body`; other sizes scale with it). */
export const OVERLAY_FONT_SIZE = { min: 13, max: 22, default: 14 } as const

/** Teleprompter speed, words per minute (speaking pace is about 150). */
export const TELEPROMPTER_WPM = { min: 80, max: 260, default: 150, step: 10 } as const

/** Overlay opacity (the glass panels' fill): 30% to 100%; 100% is fully solid. */
export const OVERLAY_OPACITY = { min: 0.3, max: 1, default: 0.9, step: 0.1 } as const

const GLASS_RGB: Record<ThemeName, { glass: string; strong: string }> = {
  dark: { glass: '24, 25, 30', strong: '32, 33, 40' },
  light: { glass: '255, 255, 255', strong: '255, 255, 255' }
}

/**
 * Glass fills for an opacity setting. At 100% both are solid (nothing shows through); below
 * that the background shows through while the text stays fully crisp (the window itself is
 * never faded).
 */
export function glassColors(theme: ThemeName, opacity: number): { glass: string; strong: string } {
  const a = Math.min(OVERLAY_OPACITY.max, Math.max(OVERLAY_OPACITY.min, opacity))
  const strong = Math.min(1, a + 0.12)
  const rgb = GLASS_RGB[theme]
  return { glass: `rgba(${rgb.glass}, ${a})`, strong: `rgba(${rgb.strong}, ${strong})` }
}

/** Overlay width presets (px). */
export const OVERLAY_WIDTHS = { compact: 560, normal: 760, wide: 960 } as const

// ---------------------------------------------------------------------------------------------
// CSS variables
// ---------------------------------------------------------------------------------------------

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

/** `--cp-*` variables that are the same in every theme. */
export function staticVariables(): Record<string, string> {
  const vars: Record<string, string> = {
    '--cp-font-family': fontFamily,
    '--cp-font-scale': '1',
    '--cp-blur-glass': `${blur.glass}px`,
    '--cp-blur-strong': `${blur.strong}px`
  }
  for (const [name, px] of Object.entries(radii)) vars[`--cp-radius-${name}`] = `${px}px`
  for (const [name, px] of Object.entries(fontSizes)) {
    vars[`--cp-text-${name}`] = `calc(${px / 16}rem * var(--cp-font-scale))`
  }
  for (const [name, w] of Object.entries(fontWeights)) vars[`--cp-weight-${name}`] = String(w)
  return vars
}

/** `--cp-*` variables for one theme. */
export function themeVariables(theme: ThemeName): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const [role, value] of Object.entries(palettes[theme])) vars[`--cp-${kebab(role)}`] = value
  for (const [name, value] of Object.entries(shadows[theme])) vars[`--cp-shadow-${name}`] = value
  return vars
}

/** The font scale for an overlay font size setting (14 px = 1). */
export function fontScale(px: number): number {
  const clamped = Math.min(OVERLAY_FONT_SIZE.max, Math.max(OVERLAY_FONT_SIZE.min, px))
  return Math.round((clamped / OVERLAY_FONT_SIZE.default) * 1000) / 1000
}

/** The whole tokens.css file (written by `npm run tokens`). */
export function renderTokensCss(): string {
  const block = (selector: string, vars: Record<string, string>, indent = '') =>
    `${indent}${selector} {\n${Object.entries(vars)
      .map(([k, v]) => `${indent}  ${k}: ${v};`)
      .join('\n')}\n${indent}}`
  return [
    '/* Generated from src/shared/tokens.ts by `npm run tokens`. Do not edit by hand. */',
    '',
    // No color-scheme here: windows opt in with data-theme (useTheme), so pages not yet on
    // the design system keep the browser's default form controls.
    block(':root', { ...staticVariables(), ...themeVariables('dark') }),
    '',
    '@media (prefers-color-scheme: light) {',
    block(':root:not([data-theme])', themeVariables('light'), '  '),
    '}',
    '',
    block(':root[data-theme="dark"]', { ...themeVariables('dark'), 'color-scheme': 'dark' }),
    '',
    block(':root[data-theme="light"]', { ...themeVariables('light'), 'color-scheme': 'light' }),
    ''
  ].join('\n')
}
