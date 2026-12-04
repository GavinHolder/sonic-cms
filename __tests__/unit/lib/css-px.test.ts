import { describe, it, expect } from 'vitest'
import { sumPxLengths } from '@/lib/css-px'

describe('sumPxLengths', () => {
  it.each([
    ['100px', 100],
    ['calc(100px + 63px)', 163],
    [' calc(140px + 0px)', 140],
    ['calc(100px + 52.5px)', 152.5],
  ])('%j -> %d', (raw, expected) => {
    expect(sumPxLengths(raw)).toBe(expected)
  })

  it.each([[''], ['auto'], ['0px'], ['calc(0px + 0px)'], ['-20px']])('%j -> null', (raw) => {
    expect(sumPxLengths(raw)).toBeNull()
  })
})
