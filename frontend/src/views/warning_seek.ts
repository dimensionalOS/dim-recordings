// Maps a timed Inspector warning (warnings.ts, recorder clock) onto Replay's absolute clock.
// Prefers exact `warning.time` when present and consistent with `warning.at`, falling back to verified relative `at`
// (exact stream endpoints when their offset matches, else `inspection.start + warning.at`; no clamping or epsilon).
// Existing Replay seek behavior (unchanged): pre-first-frame shows frame 0 within LEAD_IN (2 s) else nothing (video.ts
// shows the next keyframe); backward seek resets TF via onSeek + TF snapshot/atOrBefore (no pre-first-frame clear).
import { gap, type Inspection, type Recording, type StreamInfo, type Warning } from "../api.ts"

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

/** A finding Replay can stop at: a warning at its time on Replay's clock, or one of the gaps a gap warning lists
 * (`length`: that gap's, in seconds). `sampled`: it was looked for in only the part of its stream that was read. */
export type ReplayIssue = { t: number; warning: Warning; length?: number; sampled?: boolean }

/** as much of an inspection as replayIssues reads: warningReplayTime's part, the warnings, which streams were sampled */
type IssueInspection = Omit<SeekInspection, "streams"> & Pick<Inspection, "warnings"> & {
    streams: (TimedStream & Pick<StreamInfo, "sampled">)[]
}

/**
 * The inspection's timed findings, earliest first (the Inspector's order where times are equal): each warning
 * warningReplayTime places, a gap warning once per gap it lists (an inspection cached before gaps were listed: once, at
 * its longest). Untimed warnings and times that don't map are left out, never guessed.
 */
export function replayIssues(
    recording: Parameters<typeof warningReplayTime>[0],
    inspection: IssueInspection | null,
    overview: SeekOverview | null,
): ReplayIssue[] {
    const issues: ReplayIssue[] = []
    for (const warning of inspection?.warnings ?? []) {
        const spots: { at?: number; time?: number; length?: number }[] = warning.gaps?.longest ?? [warning]
        // as the Inspector has it (inspect.ts): a stream read in part had its gaps and rate drops looked for there
        const sampled = (warning.kind === "gap" || warning.kind === "rate drop") &&
            !!inspection?.streams.find((stream) => stream.name === warning.stream)?.sampled
        for (const { at, time, length } of spots) {
            const t = warningReplayTime(recording, inspection, overview, { ...warning, at, time })
            if (t !== null) {
                issues.push({ t, warning, length, sampled })
            }
        }
    }
    return issues.sort((a, b) => a.t - b.t)
}

/** how a sampled finding is qualified. Not by the share read: 99.75% of a stream rounds to "100%" */
const SAMPLED = " · in the sampled portion"

/**
 * What an issue is, in a line: the Inspector's own message, or for one of a gap warning's listed gaps that gap, among
 * how many (the longest listed, of all that were found). A sampled one says so.
 */
export function issueText({ warning, length, sampled }: ReplayIssue): string {
    const where = sampled ? SAMPLED : ""
    if (length === undefined) {
        return `${warning.message}${where}`
    }
    const { count, longest } = warning.gaps ?? { count: 0, longest: [] }
    const among = count > longest.length
        ? ` · one of the longest ${longest.length} of ${count}`
        : count > 1
        ? ` · one of ${count}`
        : ""
    return `${warning.stream}: a ${gap(length)} gap${among}${where}`
}

/**
 * The Inspector's own words for an issue's warning: its message and detail. A sampled one's detail ends in the share
 * read, rounded (it can say 100%), so it is left out: its message, qualified as the line is.
 */
export function issueDetail({ warning, sampled }: ReplayIssue): string {
    return sampled ? `${warning.message}${SAMPLED}` : `${warning.message} — ${warning.detail}`
}

/**
 * Where the playhead is among them, and where previous / next go (-1: nowhere). `current` is the issue it rests on:
 * `picked` while t is still that issue's time, else the first at exactly t. From an issue the steps are its neighbours
 * in the list, so findings at one moment are each reached; from anywhere else, the nearest issue before / after t.
 */
export function issueSteps(issues: ReplayIssue[], t: number, picked = -1) {
    const current = issues[picked]?.t === t ? picked : issues.findIndex((issue) => issue.t === t)
    if (current >= 0) {
        return { current, previous: current - 1, next: current + 1 < issues.length ? current + 1 : -1 }
    }
    // earliest first: the last issue before t, the first after it
    const previous = issues.reduce((last, issue, index) => (issue.t < t ? index : last), -1)
    return { current, previous, next: issues.findIndex((issue) => issue.t > t) }
}
