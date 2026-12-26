import type { SnowHandle } from './engine'

/** The snow on screen now, for the few things that touch it (Santa's sleigh); null while there is none. */
let current: SnowHandle | null = null

export const snowNow = () => current

export function setSnowNow(handle: SnowHandle | null) {
  current = handle
}

/** Sent on <html> when someone puts a ball down, finishes, nudges or breaks a snowman, and when a ball bursts or melts. */
export const SNOW_PLAY = 'snow-play'
export type SnowPlay = 'ball' | 'snowman' | 'poke' | 'burst' | 'break' | 'melted'
