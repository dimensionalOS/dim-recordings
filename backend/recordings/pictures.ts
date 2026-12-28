// One dimOS worker per app. Only Replay reads the recordings. The worker receives
// batches of encoded images and opaque recording identities, never paths from HTTP.
import { Buffer } from "node:buffer"
import { join } from "node:path"
import { dimosApp } from "../dimos_app.ts"
import { HttpError, type Route } from "../http.ts"
import { encodeImage } from "../replay/routes.ts"
import { decodeImage } from "../replay/payload.ts"
import { isCameraType, openSource } from "../replay/source.ts"
import { isVideoType, VideoFrames } from "../replay/video.ts"
import type { Library } from "./library.ts"
import { ffmpeg } from "./thumbnails.ts"
import type { FileEntry } from "./scan.ts"

const missing =
    "Update the dimOS checkout to include mem ask, run uv sync --package dimos-models --inexact there and point DIMOS_PYTHON at its .venv/bin/python."
function worker(dir: string) {
    const python = Deno.env.get("DIMOS_PYTHON") || dimosApp.dimosPython ||
        (dimosApp.dimosDir && join(dimosApp.dimosDir, ".venv", "bin", "python"))
    const env: Record<string, string> = {
        HF_HUB_DISABLE_IMPLICIT_TOKEN: "1",
        HF_HUB_DISABLE_TELEMETRY: "1",
        PYTHON_DOTENV_DISABLED: "1",
        TOKENIZERS_PARALLELISM: "false",
        PYTHONDONTWRITEBYTECODE: "1",
        PYTORCH_ENABLE_MPS_FALLBACK: "1",
    }
    const allowed = [
        "PATH",
        "HOME",
        "TMPDIR",
        "PYTHONPATH",
        "DIMOS_CLIP_DIR",
        "HF_HOME",
        "HF_HUB_CACHE",
        "HF_HUB_OFFLINE",
    ]
    for (const key of allowed) {
        const value = Deno.env.get(key)
        if (value) env[key] = value
    }
    const args = ["mem", "ask", "--stdio", "--index", join(dir, "pictures.sqlite")]
    const child = new Deno.Command(python || "dimos", {
        args: python ? ["-m", "dimos.cli.entry", ...args] : args,
        stdin: "piped",
        stdout: "piped",
        stderr: "inherit",
        clearEnv: true,
        env,
    }).spawn()
    return pipe(child)
}

export function pipe(child: Deno.ChildProcess) {
    const input = child.stdin.getWriter()
    const output = child.stdout.pipeThrough(new TextDecoderStream()).getReader()
    child.status.then(() => {
        input.close().catch(() => {})
        output.cancel().catch(() => {})
    })
    async function request(body: object) {
        await input.write(new TextEncoder().encode(JSON.stringify(body) + "\n"))
        let line = ""
        while (!line.endsWith("\n")) {
            const { done, value } = await output.read()
            if (done) throw new Error(missing)
            line += value
        }
        return JSON.parse(line)
    }
    function close() {
        try {
            // The child handle belongs to this session, including when the worker is suspended.
            child.kill("SIGKILL")
        } catch (error) {
            if (!(error instanceof Deno.errors.NotFound || error instanceof Deno.errors.BadResource)) throw error
        }
    }
    return { request, close }
}

// Flush at 16 MiB of base64. One last 36 MiB picture can add at most 48 MiB.
const limits = { reply: 180_000, stop: 3000, idle: 300_000, flushBytes: 16 * 2 ** 20, frameBytes: 36 * 2 ** 20 }
type Camera = {
    file: FileEntry
    key: string
    recording: string
    stream: string
    count: number
    start: number
    cursor: number
}
type Hit = { key: string; ts: number; others: number }

function local(peer?: Deno.Addr) {
    if (peer?.transport === "unix") return true
    if (peer?.transport !== "tcp") return false
    const ip = peer.hostname
    return ip === "::1" || /^(?:::ffff:)?127(?:\.\d{1,3}){3}$/.test(ip)
}

// Take one message per occupied half-second window. Offsets in the index
// count samples, while Replay and the video decoder use message positions.
export function samples(times: Float64Array) {
    const indexes: number[] = []
    let last = -1
    for (let i = 0; i < times.length; i++) {
        let bucket = Math.floor((times[i] - times[0]) * 2)
        // Subtracting fractional timestamps can round an exact boundary down.
        if (times[i] >= times[0] + (bucket + 1) / 2) bucket++
        if (bucket > last) {
            indexes.push(i)
            last = bucket
        }
    }
    return indexes
}

// Follow a rename without embedding all the frames again. A changed file gets a
// different key, and only keys still present in this library participate in search.
async function identity(file: FileEntry) {
    const path = await Deno.realPath(file.path)
    const { ino, dev, mtime, size } = await Deno.stat(path)
    const changed = mtime?.getTime() ?? 0
    if (changed / 1000 !== file.modified || size !== file.size || Date.now() - changed < 5000) {
        throw new Error("still being written or recently changed")
    }
    if (file.format === "db") {
        for (const suffix of ["-wal", "-journal"]) {
            try {
                if ((await Deno.stat(path + suffix)).size) {
                    throw new Error(suffix + " present, still being written or never closed")
                }
            } catch (error) {
                if (!(error instanceof Deno.errors.NotFound)) throw error
            }
        }
    }
    return JSON.stringify([dev, ino || path, size, changed])
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
class WorkerError extends HttpError {}

export function pictureRoute(
    library: Library,
    startWorker = worker,
    options: Partial<typeof limits> = {},
    decoder = ffmpeg,
): Route & { close(): void } {
    const limit = { ...limits, ...options }
    let session: ReturnType<typeof worker> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let waiting = false, cancelled = false, downloading = false
    function close() {
        clearTimeout(timer)
        session?.close()
        session = undefined
    }
    async function ask<T>(body: object): Promise<T> {
        clearTimeout(timer)
        let expired = false
        waiting = true
        cancelled = false
        let reply
        try {
            session ??= startWorker(library.config.dataDir)
            // The first CLIP request may fetch the model. Stop can still interrupt it.
            if (!downloading) {
                timer = setTimeout(() => {
                    expired = true
                    close()
                }, limit.reply)
            }
            reply = await session.request(body)
        } catch {
            close()
            if (cancelled) throw new WorkerError(409, "Picture search stopped.")
            if (expired) throw new WorkerError(504, "Picture search timed out. Search again to resume.")
            throw new WorkerError(503, missing)
        } finally {
            waiting = false
            downloading = false
            clearTimeout(timer)
            if (session) timer = setTimeout(close, limit.idle)
        }
        if (reply.error && reply.modelReady === false) throw new WorkerError(503, reply.error)
        if (reply.error) throw new HttpError(422, reply.error)
        return reply
    }

    let running = false, stopping = false, done = 0, total = 0, failed = ""
    let remaining: number | null = null
    let approved = "", snapshot = ""
    const broken = new Map<string, string>()
    const decodeErrors = new Map<string, string>()
    const progress = () => ({ running, stopping, done, total, failed, remaining, downloading })

    async function index(cameras: Camera[]) {
        let start = performance.now(), base = done, warm = false
        for (const { file, key, recording, stream, cursor, count } of cameras) {
            if (stopping) return
            let source
            try {
                if (await identity(file) !== recording) continue
                source = await openSource(file.path)
                const meta = source.streams.find((s) => s.name === stream)
                if (!meta) throw new Error("camera stream is missing")
                const video = isVideoType(meta.type) ? new VideoFrames(source, meta) : null
                const { times } = await source.index(stream)
                const positions = samples(times)
                if (!positions.length) throw new Error("no readable camera timestamps")
                total += positions.length - count
                for (let offset = cursor; offset < positions.length;) {
                    if (stopping || await identity(file) !== recording) break
                    const frames = []
                    let bytes = 0
                    for (const i of positions.slice(offset, offset + 32)) {
                        if (stopping) return
                        let data = ""
                        try {
                            const image = video
                                ? await video.frameAt(i)
                                : decodeImage(meta, await source.read(stream, i))
                            if (!image) throw new Error("no decodable pictures")
                            if (image.data.byteLength > limit.frameBytes) throw new Error("picture too large to index")
                            const encoded = (await encodeImage(image)).data
                            if (encoded.byteLength > limit.frameBytes) throw new Error("picture too large to index")
                            data = Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength).toString(
                                "base64",
                            )
                        } catch (error) {
                            if (error instanceof Deno.errors.NotFound || (error instanceof HttpError && !decoder())) {
                                throw error
                            }
                            // Preserve sample ordinals across damaged or unsupported pictures.
                            decodeErrors.set(key, reason(error))
                        }
                        frames.push([times[i], data])
                        bytes += data.length
                        if (bytes >= limit.flushBytes) break
                    }
                    if (stopping || await identity(file) !== recording) break
                    await ask({ key, offset, frames, complete: offset + frames.length === positions.length })
                    offset += frames.length
                    done += frames.length
                    const now = performance.now()
                    // Exclude one-off model startup from the throughput estimate.
                    if (warm) remaining = (now - start) / 1000 * (total - done) / (done - base)
                    else {
                        warm = true
                        base = done
                        start = now
                    }
                }
            } catch (error) {
                if (error instanceof WorkerError) throw error
                if (await identity(file).catch(() => "") === recording) broken.set(key, reason(error))
            } finally {
                source?.close()
            }
        }
    }

    async function search({ question, offset = 0, ticket }: Record<string, unknown>) {
        if (running) return progress()
        if (
            typeof question !== "string" || !question.trim() || question.length > 240 ||
            typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset % 24
        ) {
            throw new HttpError(400, "Describe an object or scene and choose a valid page.")
        }
        const cameras = new Map<string, Camera>()
        const skipped: string[] = []
        for (const file of await library.files()) {
            if (file.format === "rrd") continue
            try {
                const recording = await identity(file)
                const info = await library.inspection(file, recording)
                if (info.error) throw new Error(info.error)
                const streams = info.streams.filter((s) => s.count && isCameraType(s.type))
                // Do not search a derived embedding stream again alongside its original.
                const color = streams.filter((s) =>
                    !/depth|gray|grey|mono|infra/i.test(s.name) &&
                    !streams.some((other) => s.name === other.name + "_embedded")
                )
                for (const s of color.length ? color : streams) {
                    const video = isVideoType(s.type)
                    if (video && !decoder()) {
                        skipped.push(
                            file.id + " / " + s.name + " — install ffmpeg and restart Recordings to search video",
                        )
                        continue
                    }
                    // Older video entries could be marked complete without a decoder.
                    const key = JSON.stringify([video ? 3 : 2, recording, s.name])
                    if (broken.has(key)) {
                        skipped.push(file.id + " / " + s.name + " — " + broken.get(key))
                        continue
                    }
                    const count = Math.min(s.count, Math.floor(s.duration * 2) + 1)
                    cameras.set(key, { file, key, recording, stream: s.name, count, start: info.start ?? 0, cursor: 0 })
                }
            } catch (error) {
                skipped.push(file.id + " — " + reason(error))
            }
        }
        const keys = [...cameras.keys()].sort()
        if (!keys.length) return { recordings: 0, skipped, hits: [] }
        const plan = await ask<{ cached: boolean; progress: [number, boolean][]; empty: string[] }>({ plan: keys })
        // Older dimOS workers understand the first handshake, but cannot report empty cameras.
        if (!Array.isArray(plan.empty)) {
            close()
            throw new WorkerError(503, missing)
        }
        const todo: Camera[] = []
        for (const [i, key] of keys.entries()) {
            const camera = cameras.get(key)!
            const [cursor, complete] = plan.progress[i]
            camera.cursor = cursor
            if (!complete) todo.push(camera)
            else if (plan.empty.includes(key)) {
                skipped.push(
                    camera.file.id + " / " + camera.stream + " — " + (decodeErrors.get(key) ?? "no decodable pictures"),
                )
                cameras.delete(key)
            }
        }
        const counts = () => ({ recordings: new Set([...cameras.values()].map((c) => c.recording)).size, skipped })
        if (!cameras.size) return { ...counts(), hits: [] }
        let addition
        if (todo.length || !plan.cached) {
            done = todo.reduce((n, c) => n + c.cursor, 0)
            total = todo.reduce((n, c) => n + Math.max(c.cursor, c.count), 0)
            const signature = JSON.stringify([keys, done, total, plan.cached])
            if (!approved || ticket !== approved || signature !== snapshot) {
                if (!approved || signature !== snapshot) approved = crypto.randomUUID()
                snapshot = signature
                const pending = new Set(todo.map((c) => c.recording)).size
                if (!plan.cached || todo.length === cameras.size) {
                    return { ...counts(), ticket: approved, done, total, pending, download: !plan.cached }
                }
                addition = { ticket: approved, pending }
                for (const camera of todo) cameras.delete(camera.key)
            } else {
                approved = ""
                downloading = !plan.cached
            }
            if (!addition && todo.length) {
                running = true
                stopping = false
                failed = ""
                remaining = null
                index(todo).catch((error) => {
                    if (!stopping) failed = reason(error)
                }).finally(() => {
                    downloading = false
                    running = false
                })
                return progress()
            }
        }
        const available = [...cameras.values()]
        if (offset > available.reduce((n, c) => n + c.cursor, 0)) throw new HttpError(400, "Page is out of range.")
        const recordings = Object.fromEntries(available.map((c) => [c.key, c.recording]))
        const result = await ask<{ text: string; more: boolean; hits: Hit[] }>({
            keys: keys.filter((k) => cameras.has(k)),
            recordings,
            question,
            offset,
        })
        const hits = result.hits.map(({ key, ts, others }) => {
            const { file, stream, start } = cameras.get(key)!
            return { id: file.id, stream, ts, others, offset: ts - start }
        })
        return { ...counts(), ...result, hits, addition }
    }

    let queue = Promise.resolve()
    return {
        method: "POST",
        path: "api/pictures",
        description: "Plan, start, stop or search a local camera index",
        close,
        handler(args, request, peer) {
            const url = new URL(request.url)
            const origin = request.headers.get("origin")
            const desktop = library.config.desktopUrl
            if (
                !local(peer) ||
                (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.origin !== desktop) ||
                (origin && origin !== url.origin && origin !== desktop) ||
                request.headers.get("sec-fetch-site") === "cross-site"
            ) {
                throw new HttpError(403, "Picture search only works on the computer that Recordings runs on.")
            }
            if (args.action === "stop" && !cancelled && !(running && stopping)) {
                stopping = running
                if (waiting) {
                    cancelled = true
                    clearTimeout(timer)
                    timer = setTimeout(close, limit.stop)
                }
            }
            if (args.action === "stop" || args.action === "status" || running) return progress()
            const next = queue.then(() => search(args))
            queue = next.then(() => {}, () => {})
            return next
        },
    }
}
