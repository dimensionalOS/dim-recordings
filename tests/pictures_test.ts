// Exercise the real library, Replay frame reader and HTTP route with a stand-in for CLIP.
import { assert, assertEquals } from "@std/assert"
import { join } from "node:path"
import { handle } from "../backend/http.ts"
import { within } from "../backend/recordings/slow_fs.ts"
import { Library } from "../backend/recordings/library.ts"
import { pictureRoute, pipe, samples } from "../backend/recordings/pictures.ts"
import { INFO } from "../backend/routes.ts"
import { encode } from "../backend/replay/lcm.ts"
import { range, tempDir, writeDb } from "./fixtures.ts"

const local = "http://localhost"
async function setup(
    start: Parameters<typeof pictureRoute>[1],
    limits?: Parameters<typeof pictureRoute>[2],
    decoder?: () => string | null,
) {
    const dir = await tempDir()
    const library = new Library({
        recordingsDir: dir,
        dataDir: await tempDir(),
        desktopUrl: "",
        appName: "dim-recordings",
    })
    const path = join(dir, "warehouse.db")
    writeDb(path, [{
        name: "front",
        payload: "dimos.msgs.sensor_msgs.Image.Image",
        times: range(100, 33, 1),
        blob: () =>
            encode("sensor_msgs.Image", {
                header: { frame_id: "front" },
                width: 2,
                height: 2,
                encoding: "jpeg",
                step: 2,
                data: new Uint8Array([1, 2, 3, 4]),
            }),
    }])
    await Deno.utime(path, 1, 1)
    const route = pictureRoute(library, start, limits, decoder)
    const call = async (args: object = {}, origin = local, host = local, hostname = "127.0.0.1") => {
        const response = await handle(
            new Request(host + "/api/pictures", {
                method: "POST",
                headers: { origin },
                body: JSON.stringify({ question: "chair", ...args }),
            }),
            [route],
            INFO,
            { transport: "tcp", hostname, port: 1234 },
        )
        return { status: response!.status, ...await response!.json() }
    }
    return { path, call, close: route.close, dir }
}

Deno.test("pictures: foreign pages, live files and a missing installation", async () => {
    const { path, call } = await setup(() => {
        throw new Deno.errors.NotFound()
    })
    assertEquals((await call({}, "https://elsewhere.example")).status, 403)
    assertEquals((await call({}, "http://elsewhere.example", "http://elsewhere.example")).status, 403)
    assertEquals((await call({ question: " " })).status, 400)
    const missing = await call()
    assertEquals(missing.status, 503)
    assert(missing.error.includes("uv sync --package dimos-models --inexact"))
    const foreign = await call({ action: "stop" }, local, local, "192.0.2.1")
    assertEquals(foreign.status, 403)
    assertEquals(foreign.error, "Picture search only works on the computer that Recordings runs on.")
    assertEquals((await call({ action: "status" }, local, local, "::1")).status, 200)
    assertEquals((await call({ action: "status" }, local, local, "::ffff:192.0.2.2")).status, 403)
    await Deno.writeTextFile(path + "-wal", "busy")
    assert((await call()).skipped[0].includes("-wal present"))
})

Deno.test("pictures: old dimOS gets the checkout upgrade instructions", async () => {
    const { call, close } = await setup(() => ({
        request: () => Promise.resolve({ progress: [[0, false]], cached: true }),
        close() {},
    }))
    const response = await call()
    assertEquals(response.status, 503)
    assert(response.error.includes("uv sync --package dimos-models --inexact"))
    close()
})

Deno.test("pictures: consent, stop at a batch, resume, rename, ten searches and removal", async () => {
    let cursor = 0, complete = false, starts = 0, searching = false
    let received = false
    const resume = Promise.withResolvers<void>()
    const { path, call, close } = await setup(() => {
        starts++
        return {
            close() {},
            async request(body: object) {
                if ("plan" in body) return { cached: true, empty: [], progress: [[cursor, complete]] }
                if ("frames" in body) {
                    const batch = body as { frames: [number, string][]; offset: number; complete: boolean }
                    assertEquals(batch.offset, cursor)
                    assert(batch.frames[0][1].length)
                    if (!cursor) {
                        received = true
                        await resume.promise
                    }
                    cursor += batch.frames.length
                    complete = batch.complete
                    return {}
                }
                assert(!searching && complete)
                searching = true
                await new Promise((resolve) => setTimeout(resolve, 1))
                searching = false
                const { keys, question } = body as { keys: string[]; question: string }
                return { hits: [{ key: keys[0], ts: 109, others: 0 }], text: question }
            },
        }
    })
    async function until(first = false) {
        for (let i = 0; i < 100; i++) {
            const state = await call({ action: "status" })
            assert(!state.failed, state.failed)
            if (first ? received : !state.running) return
            await new Promise((resolve) => setTimeout(resolve, 10))
        }
        throw new Error("index did not stop")
    }
    const plan = await call()
    assertEquals(plan.total, 33)
    assertEquals((await call({ ticket: "stale" })).ticket, plan.ticket)
    assertEquals(cursor, 0)
    assert((await call({ ticket: plan.ticket })).running)
    await until(true)
    assert((await call({ action: "stop" })).stopping)
    resume.resolve()
    await until()
    const partial = await call()
    assertEquals(partial.done, 32)
    await call({ ticket: partial.ticket })
    await until()
    assertEquals(cursor, 33)
    const renamed = join(path, "..", "renamed.db")
    await Deno.rename(path, renamed)
    const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => call({ question: String(i) })))
    for (const [i, answer] of answers.entries()) {
        assertEquals(answer.text, String(i))
        assertEquals(answer.hits, [{ id: "renamed.db", stream: "front", ts: 109, offset: 9, others: 0 }])
    }
    assertEquals(starts, 1)
    await Deno.rename(renamed, renamed + ".away")
    assertEquals((await call()).hits, [])
    close()
})

Deno.test("pictures: first message per half second including gaps", () => {
    assertEquals(samples(new Float64Array([3.1, 3.2, 3.6, 3.8, 4.09, 5.2, 5.6])), [0, 2, 5, 6])
})

Deno.test("pictures: a depth-only file and a broken picture do not block either colour camera", async () => {
    const seen = new Map<string, [number, string][]>()
    const { call, dir, close } = await setup(() => ({
        close() {},
        request(body: object) {
            if ("plan" in body) {
                const keys = body.plan as string[]
                return Promise.resolve({
                    cached: true,
                    progress: keys.map((k) => [seen.get(k)?.length ?? 0, seen.has(k)]),
                    empty: keys.filter((k) => seen.has(k) && seen.get(k)!.every((f) => !f[1])),
                })
            }
            if ("frames" in body) {
                const { key, frames } = body as { key: string; frames: [number, string][] }
                seen.set(key, [...seen.get(key) ?? [], ...frames])
                return Promise.resolve({})
            }
            const { keys } = body as { keys: string[] }
            return Promise.resolve({ hits: keys.map((key) => ({ key, ts: 101, others: 0 })) })
        },
    }))
    try {
        for (const [name, streams] of [["odd", ["depth"]], ["colour", ["left", "right"]]] as const) {
            const file = join(dir, name + ".db")
            writeDb(
                file,
                streams.map((stream) => ({
                    name: stream,
                    payload: "dimos.msgs.sensor_msgs.Image.Image",
                    times: [100, 100.2, 100.5, 101],
                    blob: (i: number) =>
                        i === 2 ? new Uint8Array() : encode("sensor_msgs.Image", {
                            header: { frame_id: stream },
                            width: 2,
                            height: 2,
                            encoding: stream === "depth" ? "32FC1" : "jpeg",
                            step: 2,
                            data: new Uint8Array(16),
                        }),
                })),
            )
            await Deno.utime(file, 1, 1)
        }
        const plan = await call()
        assertEquals(plan.pending, 3)
        await call({ ticket: plan.ticket })
        for (let i = 0; i < 100 && (await call({ action: "status" })).running; i++) {
            await new Promise((r) => setTimeout(r, 10))
        }
        const result = await call()
        assertEquals(result.recordings, 2, JSON.stringify(result))
        assertEquals(result.hits.map((h: { stream: string }) => h.stream).sort(), ["front", "left", "right"])
        assert(result.skipped[0].includes("odd.db / depth") && result.skipped[0].includes("32FC1"))
        const left = [...seen].find(([key]) => key.includes("left"))![1]
        assertEquals(left.map(([t, data]) => [t, !!data]), [[100, true], [100.5, false], [101, true]])
        assertEquals((await call({ action: "status" })).remaining, 0)
    } finally {
        close()
    }
})

async function finished(call: (args: object) => Promise<{ running: boolean; failed: string }>) {
    for (let i = 0; i < 100; i++) {
        const state = await call({ action: "status" })
        if (!state.running) {
            assertEquals(state.failed, "")
            return
        }
        await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error("index still running")
}

Deno.test("pictures: oversized frames keep their ordinals without sending the image", async () => {
    const frames: [number, string][] = []
    const { call, close } = await setup(() => ({
        close() {},
        request(body: object) {
            if ("plan" in body) return Promise.resolve({ cached: true, empty: [], progress: [[0, false]] })
            frames.push(...(body as { frames: [number, string][] }).frames)
            return Promise.resolve({})
        },
    }), { frameBytes: 3 })
    try {
        await call({ ticket: (await call()).ticket })
        await finished(call)
        assertEquals(frames, range(100, 33, 1).map((ts) => [ts, ""]))
    } finally {
        close()
    }
})

Deno.test("pictures: a rename after a byte-limited batch resumes under the new name", async () => {
    let cursor = 0
    const { path, dir, call, close } = await setup(() => ({
        close() {},
        async request(body: object) {
            if ("plan" in body) return { cached: true, empty: [], progress: [[cursor, cursor === 33]] }
            if ("frames" in body) {
                const batch = body as { offset: number; frames: [number, string][]; complete: boolean }
                assertEquals(batch.offset, cursor)
                assertEquals(batch.frames[0][0], 100 + cursor)
                assertEquals(batch.complete, cursor + batch.frames.length === 33)
                if (!cursor) await Deno.rename(path, join(dir, "renamed.db"))
                cursor += batch.frames.length
                return {}
            }
            return { hits: [{ key: (body as { keys: string[] }).keys[0], ts: 100, others: 0 }] }
        },
    }), { flushBytes: 120 }) // 15 pictures of eight base64 bytes each
    try {
        await call({ ticket: (await call()).ticket })
        await finished(call)
        const retry = await call()
        assertEquals(retry.skipped, [])
        assertEquals(retry.done, 15)
        await call({ ticket: retry.ticket })
        await finished(call)
        assertEquals((await call()).hits[0].id, "renamed.db")
    } finally {
        close()
    }
})

Deno.test("pictures: report the rejected camera and keep indexing the next recording", async () => {
    const complete = new Set<string>()
    const { dir, call, close } = await setup(() => ({
        close() {},
        request(body: object) {
            if ("plan" in body) {
                return Promise.resolve({
                    cached: true,
                    empty: [],
                    progress: (body.plan as string[]).map((k) => [0, complete.has(k)]),
                })
            }
            if ("key" in body && typeof body.key === "string") {
                const { key } = body
                if (key.includes("invalid")) return Promise.resolve({ error: "broken PNG file", modelReady: true })
                complete.add(key)
                return Promise.resolve({})
            }
            return Promise.resolve({ hits: [{ key: (body as { keys: string[] }).keys[0], ts: 100, others: 0 }] })
        },
    }))
    try {
        const file = join(dir, "damaged.db")
        writeDb(file, [{ name: "invalid", payload: "dimos.msgs.sensor_msgs.Image.Image", times: [1] }])
        await Deno.utime(file, 1, 1)
        await call({ ticket: (await call()).ticket })
        await finished(call)
        const result = await call()
        assertEquals(result.skipped, ["damaged.db / invalid — broken PNG file"])
        assertEquals(result.hits[0].id, "warehouse.db")
    } finally {
        close()
    }
})

Deno.test("pictures: an uncached first batch can outlast the normal reply limit", async () => {
    let batches = 0, closed = false
    const first = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const { call, close } = await setup(() => ({
        close() {
            closed = true
        },
        async request(body: object) {
            if ("plan" in body) return { cached: false, empty: [], progress: [[0, false]] }
            if (++batches === 1) {
                first.resolve()
                await release.promise
            }
            return {}
        },
    }), { reply: 40, stop: 20, idle: 1000 })
    try {
        const plan = await call()
        assert(plan.download)
        assert((await call({ ticket: plan.ticket })).downloading)
        await within(first.promise, "first uncached batch", 1000)
        await new Promise((r) => setTimeout(r, 75))
        assert(!closed)
        assert((await call({ action: "status" })).downloading)
        release.resolve()
        await finished(call)
        assertEquals(batches, 2)
        assertEquals((await call({ action: "status" })).downloading, false)
    } finally {
        release.resolve()
        close()
    }
})

Deno.test("pictures: missing ffmpeg leaves video pending and the indexed recording searchable", async () => {
    let installed = false, retried = false
    const { dir, call, close } = await setup(
        () => ({
            close() {},
            request(body: object) {
                if ("plan" in body) {
                    return Promise.resolve({
                        cached: true,
                        empty: [],
                        progress: (body.plan as string[]).map((k) => k.includes("video") ? [0, false] : [33, true]),
                    })
                }
                if ("frames" in body) {
                    assert(installed && "key" in body && String(body.key).includes("video"))
                    retried = true
                    return Promise.resolve({})
                }
                const { keys } = body as { keys: string[] }
                assertEquals(keys.length, 1)
                return Promise.resolve({ hits: [{ key: keys[0], ts: 100, others: 0 }] })
            },
        }),
        undefined,
        () => installed ? "ffmpeg" : null,
    )
    try {
        const file = join(dir, "film.db")
        writeDb(file, [{ name: "video", payload: "foxglove_msgs.CompressedVideo", times: [1] }])
        await Deno.utime(file, 1, 1)
        const absent = await call()
        assert(absent.skipped[0].includes("ffmpeg"))
        assertEquals(absent.hits[0].id, "warehouse.db")
        installed = true
        const retry = await call()
        assertEquals(retry.skipped, [])
        assertEquals(retry.hits[0].id, "warehouse.db")
        assertEquals(retry.addition.pending, 1)
        assert(retry.addition.ticket)
        assert(!retried)
        assert((await call({ ticket: retry.addition.ticket })).running)
        await finished(call)
        assert(retried)
    } finally {
        close()
    }
})

// A real child that answers planning requests and then ignores frame batches.
// The short timers exercise the same paths as Stop, stalled inference and idle exit.
for (const mode of ["stop", "timeout", "idle", "shutdown"]) {
    Deno.test("pictures: worker exits on " + mode, async () => {
        let child: Deno.ChildProcess | undefined
        const batch = Promise.withResolvers<void>()
        const { call, close } = await setup(() => {
            child = new Deno.Command(Deno.execPath(), {
                args: [
                    "eval",
                    "--no-lock",
                    "--no-config",
                    `
                    for await (const line of Deno.stdin.readable.pipeThrough(new TextDecoderStream())) {
                        if (line.includes('"plan"')) console.log(JSON.stringify({cached:true,progress:[[0,false]],empty:[]}))
                    }
                `,
                ],
                stdin: "piped",
                stdout: "piped",
            }).spawn()
            const session = pipe(child)
            return {
                ...session,
                request(body: object) {
                    if ("frames" in body) batch.resolve()
                    return session.request(body)
                },
            }
        }, { reply: mode === "timeout" ? 500 : 5000, stop: 40, idle: mode === "idle" ? 80 : 5000 })
        try {
            const { ticket } = await call()
            assert(ticket && child)
            if (mode !== "idle") {
                assert((await call({ ticket })).running)
                await within(batch.promise, "batch start", 1500)
                if (mode === "stop") await call({ action: "stop" })
                if (mode === "shutdown") close()
            }
            const status = await within(child.status, "worker exit", 2000)
            assertEquals(status.signal, "SIGKILL")
            await new Promise((r) => setTimeout(r, 10))
            const state = await call({ action: "status" })
            assertEquals(state.running, false)
            if (mode === "stop") assertEquals(state.failed, "")
            if (mode === "timeout") assert(state.failed.includes("timed out"))
        } finally {
            close()
        }
    })
}
