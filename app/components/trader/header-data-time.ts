import { describeDataTime } from '@/lib/utils/data-time'

/**
 * The trader header's "Updated …" time. Only source-capture times qualify:
 * the detail's source watermark, then the serving board snapshot's capture
 * time. `trackedSince` (when Arena first saw the trader), the score compute
 * time and the render time are never substitutes; with no valid source time
 * the label stays hidden.
 */
export function resolveHeaderDataTime(
  detailSourceAsOf: string | null | undefined,
  servingSnapshotAsOf: string | null | undefined
): string | undefined {
  return (
    describeDataTime(detailSourceAsOf).iso ?? describeDataTime(servingSnapshotAsOf).iso ?? undefined
  )
}

/**
 * Capture time of the first-screen entry the header's headline figures come
 * from. The headline may be the 30D or 7D board when the trader has no 90D
 * row; reading the 90D entry unconditionally left such a profile with no data
 * time at all. No fallback to another window: that would date these figures
 * with a different board's capture.
 */
export function headlineEntryAsOf(
  entries: ReadonlyArray<{ timeframe: number; provenance: { asOf: string } }> | null | undefined,
  headlineWindow: string | null | undefined
): string | undefined {
  const timeframe = Number.parseInt(headlineWindow ?? '90d', 10)
  return entries?.find((entry) => entry.timeframe === timeframe)?.provenance.asOf
}
