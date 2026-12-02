
import type { ArtDef } from '../types.ts'
import { poses } from './poses.ts'
import * as mascotBody from './body.ts'
import * as mascotProps from './props.ts'

export const mascotBatches = { poses } as const
export const mascot = { ...poses } satisfies Record<string, ArtDef>
export type MascotPose = keyof typeof mascot
export { mascotBody }
export { mascotProps }
