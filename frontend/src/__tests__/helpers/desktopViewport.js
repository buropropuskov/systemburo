import { vi } from 'vitest'

// jsdom вычисляет matchMedia по собственному экрану 1024 px даже после смены innerWidth.
export function desktopViewport(width = 1440) {
  vi.stubGlobal('innerWidth', width)
  vi.stubGlobal('matchMedia', (media) => {
    const maxWidth = media.match(/\(max-width:\s*([\d.]+)px\)/)
    return Object.assign(new EventTarget(), {
      media, matches: Boolean(maxWidth && width <= Number(maxWidth[1])),
    })
  })
}
