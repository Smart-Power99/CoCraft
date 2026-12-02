import { defineRecipe } from './index.ts'
import { drawSelectFrame } from './select-frame-ink.ts'

export interface SelectParams {
  disabled?: boolean
  invalid?: boolean
}

export const selectRecipe = defineRecipe<SelectParams>({
  id: 'select',
  kind: 'field',
  layers: ['rest', 'hover', 'focus', 'open', 'invalid', 'disabled'],
  lazy: ['focus', 'hover'],
  pad: 12,
  draw(ink, box, params, ctx) {
    drawSelectFrame(ink, box, { ...params, openable: true }, ctx)
  },
})
