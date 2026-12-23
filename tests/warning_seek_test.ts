// Inspector warning-to-Replay mapping (frontend/src/views/warning_seek.ts) against warnings.ts and Replay.
import { assertEquals } from "@std/assert"
import { join } from "node:path"
import { inspect } from "../backend/recordings/inspect.ts"
import { atOrBefore, openSource } from "../backend/replay/source.ts"
import { warningReplayTime } from "../frontend/src/views/warning_seek.ts"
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
