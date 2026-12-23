// Maps a timed Inspector warning (warnings.ts, recorder clock) onto Replay's absolute clock.
// Prefers exact `warning.time` when present and consistent with `warning.at`, falling back to verified relative `at`
// (exact stream endpoints when their offset matches, else `inspection.start + warning.at`; no clamping or epsilon).
// Existing Replay seek behavior (unchanged): pre-first-frame shows frame 0 within LEAD_IN (2 s) else nothing (video.ts
// shows the next keyframe); backward seek resets TF via onSeek + TF snapshot/atOrBefore (no pre-first-frame clear).
import type { Inspection, Recording, StreamInfo, Warning } from "../api.ts"

type TimedStream = Pick<StreamInfo, "name" | "start" | "end">
type SeekInspection = Pick<Inspection, "start" | "end" | "error"> & {
    streams: TimedStream[]
    tf: Pick<Inspection["tf"], "source">
}
type SeekOverview = { id: string; start: number; end: number; streams: (TimedStream & { count: number })[] }

const spanOk = (start: number | null, end: number | null): start is number =>
    typeof start === "number" && typeof end === "number" &&
    Number.isFinite(start) && Number.isFinite(end) && end >= start

export function warningReplayTime(
    recording: Pick<Recording, "id" | "format" | "error" | "opens">,
    inspection: SeekInspection | null,
    overview: SeekOverview | null,
    warning: Warning,
): number | null {
    if (
        !recording.id || recording.format === "rrd" || recording.error || !inspection || inspection.error ||
        !recording.opens.some((open) => open.target === "replayer" && open.ok) ||
        !overview || overview.id !== recording.id ||
        !overview.streams.some((stream) => stream.count > 0 && spanOk(stream.start, stream.end)) ||
        !spanOk(inspection.start, inspection.end) || !spanOk(overview.start, overview.end) ||
        inspection.start !== overview.start ||
        typeof warning.at !== "number" || !Number.isFinite(warning.at) || warning.at < 0
    ) {
        return null
    }
    const aligned = (name: string) => {
        const insp = inspection.streams.find((stream) => stream.name === name)
        const ov = overview.streams.find((stream) => stream.name === name)
        return insp && ov && ov.count > 0 && spanOk(insp.start, insp.end) && spanOk(ov.start, ov.end) &&
                insp.start === ov.start
            ? { start: insp.start, inspEnd: insp.end!, end: Math.min(insp.end!, ov.end!) }
            : null
    }
    const streamSpan = warning.stream ? aligned(warning.stream) : null
    if (warning.stream && !streamSpan) {
        return null
    }
    let raw: number
    if (warning.time !== undefined) {
        if (
            typeof warning.time !== "number" || !Number.isFinite(warning.time) ||
            warning.time - inspection.start !== warning.at
        ) {
            return null
        }
        raw = warning.time
    } else if (streamSpan && streamSpan.start - inspection.start === warning.at) {
        raw = streamSpan.start
    } else if (streamSpan && streamSpan.inspEnd - inspection.start === warning.at) {
        raw = streamSpan.inspEnd
    } else {
        raw = inspection.start + warning.at
    }
    const t = raw === 0 ? 0 : raw
    const maxEnd = Math.min(inspection.end!, overview.end)
    if (!Number.isFinite(t) || t < inspection.start || t > maxEnd) {
        return null
    }
    if (streamSpan) {
        return t >= streamSpan.start && t <= streamSpan.end ? t : null
    }
    if (warning.frame) {
        const tfStreams = inspection.tf.source?.split(" + ").filter(Boolean) ?? []
        const spans = tfStreams.map(aligned)
        if (!spans.length || spans.some((span) => !span) || !spans.some((span) => t >= span!.start && t <= span!.end)) {
            return null
        }
    }
    return t
}
