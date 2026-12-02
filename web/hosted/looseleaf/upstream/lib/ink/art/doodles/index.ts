
import type { ArtDef } from '../types.ts'
import { nature } from './nature.ts'
import { things } from './things.ts'
import { marks } from './marks.ts'

export const doodleBatches = { nature, things, marks } as const
export const doodles = { ...nature, ...things, ...marks } satisfies Record<string, ArtDef>
export type DoodleName = keyof typeof doodles
