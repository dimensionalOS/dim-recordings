// The list's warning filter: recordings with a warning of one kind, in one stream, or both. A row's `warningKinds`
// pairs each warning's kind with its stream, so "both" is one warning, never a gap in one stream and a late start in
// another.
import type { Recording, Warning } from "./api.ts"

/** what's picked; none: any warning */
export type WarningFilter = Partial<Pick<Warning, "kind" | "stream">>
type Row = Pick<Recording, "warnings" | "warningKinds">

const matching = (row: Row, { kind, stream }: WarningFilter) =>
    (row.warningKinds ?? []).filter((w) => (!kind || w.kind === kind) && (!stream || w.stream === stream))

export const hasWarning = (row: Row, filter: WarningFilter) =>
    filter.kind || filter.stream ? matching(row, filter).length > 0 : (row.warnings ?? 0) > 0

/** Each kind (or stream) there is to pick, with how many recordings that leaves, given what's picked of the other. The
 * one picked stays, at 0 once no recording has it. */
export function warningCounts(rows: Row[], key: keyof WarningFilter, filter: WarningFilter): [string, number][] {
    const picked = filter[key]
    const counts = new Map<string, number>(picked ? [[picked, 0]] : [])
    for (const row of rows) {
        for (const value of new Set(matching(row, { ...filter, [key]: undefined }).map((w) => w[key]))) {
            if (value) {
                counts.set(value, (counts.get(value) ?? 0) + 1)
            }
        }
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b))
}
