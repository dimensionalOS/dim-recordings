// Inspector warning-to-Replay mapping (frontend/src/views/warning_seek.ts) against warnings.ts and Replay.
import { assertEquals } from "@std/assert"
import { join } from "node:path"
import { inspect } from "../backend/recordings/inspect.ts"
import { atOrBefore, openSource } from "../backend/replay/source.ts"
import {
    issueDetail,
    issueSteps,
    issueText,
    replayIssues,
    warningReplayTime,
} from "../frontend/src/views/warning_seek.ts"
import { lcmImage, lcmTf, tempDir, writeDb } from "./fixtures.ts"

const opens = [{ target: "replayer" as const, label: "Replayer", ok: true, reason: "" }]
const grid = (cs: number, n: number) => Array.from({ length: n }, (_, i) => (cs + i * 10) / 100)

Deno.test("warningReplayTime: fractional origin preserves exact sample on gaps and both stream boundaries", async () => {
    const path = join(await tempDir(), "frac.db")
    const img = () => lcmImage(4, 3)
    const tfBlob = (i: number) =>
        i === 0 ? lcmTf("base_link", "once") : i === 1 ? lcmTf("map", "odom") : lcmTf("world", "odom")
    writeDb(path, [
        { name: "odom", payload: "nav_msgs.Odometry", times: grid(210, 301) },
        { name: "late_image", payload: "sensor_msgs.Image", times: grid(720, 250), blob: img },
        { name: "gap_image", payload: "sensor_msgs.Image", times: [...grid(210, 52), ...grid(1220, 150)], blob: img },
        { name: "early_image", payload: "sensor_msgs.Image", times: grid(211, 113), blob: img },
        { name: "tf", payload: "tf2_msgs.TFMessage", times: [2.1, 3.1, 4.1], blob: tfBlob },
    ])
    const inspection = await inspect(path)
    const source = await openSource(path)
    try {
        const indexed = await Promise.all(
            source.streams.map(async (m) => ({
                name: m.name,
                count: m.count,
                times: (await source.index(m.name)).times,
            })),
        )
        const streams = indexed.map(({ name, count, times }) => ({
            name,
            count,
            start: times[0],
            end: times[times.length - 1],
        }))
        const rec = { id: "frac.db", format: "db" as const, error: null, opens }
        const ov = { id: "frac.db", start: 2.1, end: 32.1, streams }
        const find = (kind: string, stream?: string) =>
            inspection.warnings.find((w) => w.kind === kind && (stream === undefined || w.stream === stream))!

        const lateT = warningReplayTime(rec, inspection, ov, find("starts late", "late_image"))
        const gapT = warningReplayTime(rec, inspection, ov, find("gap", "gap_image"))
        const gapTimes = indexed.find((s) => s.name === "gap_image")!.times
        assertEquals(lateT, 7.2)
        assertEquals(gapT, 7.2)
        assertEquals(gapTimes[atOrBefore(gapTimes, gapT!)], 7.2)
        assertEquals(warningReplayTime(rec, inspection, ov, find("stops early", "early_image")), 13.31)
        assertEquals(warningReplayTime(rec, inspection, ov, find("published once")), 2.1)
        assertEquals(warningReplayTime(rec, inspection, ov, find("two parents")), null)

        // Keep legacy timestamps usable, but don't seek on a mismatched clock or a shortened stream.
        const gap = find("gap", "gap_image")
        const legacy = { ...gap, time: undefined }
        const late = find("starts late", "late_image")
        assertEquals(warningReplayTime(rec, inspection, ov, { ...late, time: undefined }), 7.2)
        for (const at of [undefined, -1, NaN, Infinity, 31]) {
            assertEquals(warningReplayTime(rec, inspection, ov, { ...legacy, at }), null)
        }
        assertEquals(warningReplayTime(rec, inspection, ov, { ...gap, time: 8 }), null)
        assertEquals(warningReplayTime(rec, inspection, { ...ov, start: 0 }, gap), null)
        assertEquals(warningReplayTime(rec, inspection, { ...ov, id: "other.db" }, gap), null)
        assertEquals(warningReplayTime({ ...rec, opens: [] }, inspection, ov, gap), null)
        const shorter = streams.map((s) => s.name === "gap_image" ? { ...s, end: 7.1 } : s)
        assertEquals(warningReplayTime(rec, inspection, { ...ov, streams: shorter }, gap), null)
    } finally {
        source.close()
    }
})

Deno.test("replayIssues: each of a stream's listed gaps is a stop on Replay's clock, in order; no time is guessed", async () => {
    const path = join(await tempDir(), "gaps.db")
    const img = () => lcmImage(4, 3)
    writeDb(path, [
        { name: "odom", payload: "nav_msgs.Odometry", times: grid(210, 301) },
        { name: "late_image", payload: "sensor_msgs.Image", times: grid(720, 250), blob: img },
        {
            name: "gap_image",
            payload: "sensor_msgs.Image",
            // silent after 7.2 (1.5 s), 14.2 (2.5 s: the longest, the warning's own time) and 24.2 (1.2 s)
            times: [...grid(210, 52), ...grid(870, 56), ...grid(1670, 76), ...grid(2540, 68)],
            blob: img,
        },
        { name: "tf", payload: "tf2_msgs.TFMessage", times: [2.1], blob: () => lcmTf("base_link", "once") },
    ])
    const inspection = await inspect(path)
    const source = await openSource(path)
    const streams = await Promise.all(source.streams.map(async ({ name, count }) => {
        const { times } = await source.index(name)
        return { name, count, start: times[0], end: times[times.length - 1], times }
    }))
    source.close()
    const rec = { id: "gaps.db", format: "db" as const, error: null, opens }
    const ov = { id: "gaps.db", start: 2.1, end: 32.1, streams }
    const stops = (issues: ReturnType<typeof replayIssues>) =>
        issues.map(({ t, warning }) => `${warning.kind} ${warning.stream ?? warning.frame} ${t}`)

    // the Inspector lists one gap warning (at its longest gap) and an untimed frame; Replay stops at every gap
    assertEquals(inspection.warnings.map((w) => [w.kind, w.at]), [
        ["unplaced", undefined],
        ["published once", 0],
        ["starts late", 7.2 - 2.1],
        ["gap", 14.2 - 2.1],
    ])
    const issues = replayIssues(rec, inspection, ov)
    assertEquals(stops(issues), [
        "published once once 2.1",
        "starts late late_image 7.2",
        "gap gap_image 7.2",
        "gap gap_image 14.2",
        "gap gap_image 24.2",
    ])
    // what each stop is: the Inspector's own message, or the gap it stops at and how many there are
    assertEquals(issues.map(issueText), [
        "TF: base_link → once is published once",
        "late_image: starts 5.10 s in",
        "gap_image: a 1.50 s gap · one of 3",
        "gap_image: a 2.50 s gap · one of 3",
        "gap_image: a 1.20 s gap · one of 3",
    ])
    // earliest first whatever order the Inspector ranks its warnings in; findings at one moment keep that order
    assertEquals(stops(replayIssues(rec, { ...inspection, warnings: [...inspection.warnings].reverse() }, ov)), [
        "published once once 2.1",
        "gap gap_image 7.2",
        "starts late late_image 7.2",
        "gap gap_image 14.2",
        "gap gap_image 24.2",
    ])
    // each gap stop is the stream's last sample before the silence it measured, in Replay's own index
    const gapTimes = streams.find((s) => s.name === "gap_image")!.times
    for (const { t, length } of issues.slice(2)) {
        assertEquals(gapTimes[atOrBefore(gapTimes, t) + 1] - t, length)
    }

    // an inspection cached before gaps were listed still stops at its longest gap; a listed gap off the clock is dropped
    const [unplaced, , , gap] = inspection.warnings
    assertEquals(stops(replayIssues(rec, { ...inspection, warnings: [{ ...gap, gaps: undefined }] }, ov)), [
        "gap gap_image 14.2",
    ])
    assertEquals(issueText({ t: 14.2, warning: { ...gap, gaps: undefined } }), "gap_image: 3 gaps, longest 2.50 s")
    // of a long recording's gaps only the longest are listed: said so
    assertEquals(
        issueText({ t: 14.2, warning: { ...gap, gaps: { ...gap.gaps!, count: 20 } }, length: 2.5 }),
        "gap_image: a 2.50 s gap · one of the longest 3 of 20",
    )
    // a stream read in part (99.75% of it: "100%" in the Inspector's detail) had its gaps and rate drops looked for in
    // that part alone. Those stops say so and give no share; no other finding does
    const read = (w: typeof gap) => ({ ...w, detail: `${w.detail} · in the 100% of it read` })
    const partly = (name: string, warnings = inspection.warnings) => {
        const streams = inspection.streams.map((s) => s.name === name ? { ...s, sampled: 0.9975 } : s)
        return replayIssues(rec, { ...inspection, streams, warnings }, ov)
    }
    assertEquals(partly("late_image").map(issueText), issues.map(issueText))
    assertEquals(
        issueText(partly("gap_image", [read(gap)])[0]),
        "gap_image: a 1.50 s gap · one of 3 · in the sampled portion",
    )
    // so do a summary cached before gaps were listed and a rate drop, in the line and in its tooltip
    const drop = { ...gap, kind: "rate drop", message: "gap_image: rate drops to 2.0 Hz for 12.0 s", gaps: undefined }
    for (const words of [issueText, issueDetail]) {
        assertEquals(partly("gap_image", [read({ ...gap, gaps: undefined }), read(drop)]).map(words), [
            "gap_image: 3 gaps, longest 2.50 s · in the sampled portion",
            "gap_image: rate drops to 2.0 Hz for 12.0 s · in the sampled portion",
        ])
    }
    assertEquals(issueDetail(issues[3]), `${gap.message} — ${gap.detail}`)
    const [first, longest, last] = gap.gaps!.longest
    const odd = [{ ...first, time: 7.3 }, longest, { ...last, at: NaN }, { ...last, at: 33.1 - 2.1, time: 33.1 }]
    assertEquals(
        stops(replayIssues(rec, { ...inspection, warnings: [{ ...gap, gaps: { count: 9, longest: odd } }] }, ov)),
        ["gap gap_image 14.2"],
    )
    const shorter = streams.map((s) => s.name === "gap_image" ? { ...s, end: 14.2 } : s)
    assertEquals(stops(replayIssues(rec, { ...inspection, warnings: [gap] }, { ...ov, streams: shorter })), [
        "gap gap_image 7.2",
        "gap gap_image 14.2",
    ])
    // not this recording, another clock, unread, or a file Replay doesn't open: nothing
    assertEquals(replayIssues(rec, inspection, { ...ov, id: "other.db" }), [])
    assertEquals(replayIssues(rec, inspection, { ...ov, start: 0 }), [])
    assertEquals(replayIssues(rec, null, ov), [])
    assertEquals(replayIssues({ ...rec, format: "rrd" }, inspection, ov), [])
    assertEquals(replayIssues(rec, { ...inspection, warnings: [unplaced] }, ov), [])

    // previous / next: from the playhead, then one issue at a time, so the two at 7.2 are each reached
    assertEquals(issueSteps(issues, 2.1), { current: 0, previous: -1, next: 1 })
    assertEquals(issueSteps(issues, 5), { current: -1, previous: 0, next: 1 })
    assertEquals(issueSteps(issues, 7.2), { current: 1, previous: 0, next: 2 })
    assertEquals(issueSteps(issues, 7.2, 2), { current: 2, previous: 1, next: 3 })
    assertEquals(issueSteps(issues, 7.2, 4), { current: 1, previous: 0, next: 2 })
    assertEquals(issueSteps(issues, 24.2), { current: 4, previous: 3, next: -1 })
    assertEquals(issueSteps(issues, 30), { current: -1, previous: 4, next: -1 })
    assertEquals(issueSteps([], 5), { current: -1, previous: -1, next: -1 })
})
