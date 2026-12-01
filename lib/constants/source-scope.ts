/**
 * Sources whose published ranking covers only part of the board, and the
 * i18n key that says which part ({name} = the source's display name).
 *
 * bitget_futures (#715): the board lists its zero-return traders in one tie
 * that is not served in a stable order, so only the traders whose ROI for the
 * window is not zero can be proven complete and published (owner decision
 * 2026-11-30). The ingest proof is BITGET_FUTURES_LEADERBOARD_EXHAUSTION.
 */
const SOURCE_POPULATION_SCOPE_KEYS: Readonly<Record<string, string>> = Object.freeze({
  bitget_futures: 'sourceScopeNonZeroRoi',
})

/** The i18n key of the source's population-scope note, or null for a whole board. */
export function sourcePopulationScopeKey(source: string): string | null {
  return Object.prototype.hasOwnProperty.call(SOURCE_POPULATION_SCOPE_KEYS, source)
    ? SOURCE_POPULATION_SCOPE_KEYS[source]
    : null
}
