
import type { ArtDef } from '../types.ts'
import { arrows } from './arrows.ts'
import { marks } from './marks.ts'
import { status } from './status.ts'
import { layout } from './layout.ts'
import { files } from './files.ts'
import { comms } from './comms.ts'
import { devData } from './dev-data.ts'
import { textNatureMisc } from './text-nature-misc.ts'
import { media } from './media.ts'
import { commerceTime } from './commerce-time.ts'

export const iconBatches = { arrows, marks, status, layout, files, comms, devData, textNatureMisc, media, commerceTime } as const
export const icons = { ...arrows, ...marks, ...status, ...layout, ...files, ...comms, ...devData, ...textNatureMisc, ...media, ...commerceTime } satisfies Record<string, ArtDef>
export type IconName = keyof typeof icons
export * from './aliases.ts'
