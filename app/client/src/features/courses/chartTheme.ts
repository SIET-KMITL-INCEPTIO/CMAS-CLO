/**
 * The look every recharts chart on the overview shares. recharts' own defaults
 * (white tooltip, #ccc hover band, #666 axis text) are fixed light colours; these
 * are the theme's variables, so the charts follow light and dark (#180).
 */
export const AXIS_TICK = { fontSize: 12, fill: "var(--dim)" }
export const AXIS_LINE = { stroke: "var(--edge-strong)" }
export const GRID = { stroke: "var(--edge)", strokeDasharray: "3 3" }
/** The hovered row: a tint of the text colour, lighter than any bar in either theme. */
export const HOVER_BAND = { fill: "var(--ink)", fillOpacity: 0.06 }

const graphemes = new Intl.Segmenter("th", { granularity: "grapheme" })

/**
 * `text` in at most `max` visible characters, the last one "…" when it was cut.
 * Counted by grapheme: slice() would cut between a Thai consonant and its vowel or tone mark.
 */
export function ellipsize(text: string, max: number): string {
  const parts = Array.from(graphemes.segment(text), (s) => s.segment)
  if (parts.length <= max) return text
  return `${parts
    .slice(0, max - 1)
    .join("")
    .trimEnd()}…`
}
