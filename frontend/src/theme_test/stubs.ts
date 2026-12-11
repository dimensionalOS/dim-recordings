// theme-test.html runs with no backend, robot or network: fetch, WebSocket and the image URLs the views build are
// answered here from fixtures.ts, the same way every time.
import { encodeLcm } from "dimos-react"
import { api } from "../api.ts"
import { replayApi } from "../replay/api.ts"
import { DRIVES, INSPECTION, JOBS, LIST, OVERVIEW, PATH, RECORDINGS, timeline, TRAY } from "./fixtures.ts"

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

function answer(method: string, url: URL): Response {
    const path = url.pathname.replace(/^.*?\/api\//, "api/")
    if (method !== "GET") {
        return json({})
    }
    if (path === "api/recordings") {
        return json(LIST)
    }
    if (path === "api/jobs") {
        return json({ jobs: JOBS })
    }
    if (path === "api/uploads") {
        return json(TRAY)
    }
    if (path === "api/drives") {
        return json(DRIVES)
    }
    if (/^api\/replay\/[^/]+\/timeline$/.test(path)) {
        return json(timeline(Number(url.searchParams.get("bins") ?? 160)))
    }
    if (/^api\/replay\/[^/]+\/path$/.test(path)) {
        return json({ stream: url.searchParams.get("stream"), frame: "world", points: PATH })
    }
    if (/^api\/replay\/[^/]+$/.test(path)) {
        return json(OVERVIEW)
    }
    const recording = /^api\/recordings\/(.+)$/.exec(path)
    if (recording) {
        const found = RECORDINGS.find((r) => r.id === decodeURIComponent(recording[1])) ?? RECORDINGS[0]
        return json({ ...found, inspection: INSPECTION })
    }
    return json({ error: "not in the theme test's fixtures" }, 404)
}

/** A made-up camera frame (a room: wall, floor, two boxes, a doorway), drawn the same on every load. */
function cameraFrame(width: number, height: number, variant = 0): HTMLCanvasElement {
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    const g = canvas.getContext("2d")!
    const horizon = height * 0.55
    const wall = g.createLinearGradient(0, 0, 0, horizon)
    wall.addColorStop(0, "#c9c3b5") // theme-ok: the fake camera frame's picture (sample data)
    wall.addColorStop(1, "#a39d90") // theme-ok: the fake camera frame's picture (sample data)
    g.fillStyle = wall
    g.fillRect(0, 0, width, horizon)
    const floor = g.createLinearGradient(0, horizon, 0, height)
    floor.addColorStop(0, "#6d5f4e") // theme-ok: the fake camera frame's picture (sample data)
    floor.addColorStop(1, "#3e342a") // theme-ok: the fake camera frame's picture (sample data)
    g.fillStyle = floor
    g.fillRect(0, horizon, width, height - horizon)
    g.fillStyle = "#2f3a48" // theme-ok: the fake camera frame's picture (sample data)
    g.fillRect(width * (0.62 + variant * 0.05), height * 0.18, width * 0.16, horizon - height * 0.18)
    g.fillStyle = "#b5672f" // theme-ok: the fake camera frame's picture (sample data)
    g.fillRect(width * 0.12, horizon - height * 0.12, width * 0.22, height * 0.22)
    g.fillStyle = "#d08a4c" // theme-ok: the fake camera frame's picture (sample data)
    g.fillRect(width * 0.12, horizon - height * 0.12, width * 0.22, height * 0.04)
    g.fillStyle = "#4f7a5a" // theme-ok: the fake camera frame's picture (sample data)
    g.fillRect(width * 0.4, horizon - height * 0.05, width * 0.1, height * 0.14)
    return canvas
}

const frameUrl = cameraFrame(320, 180).toDataURL("image/png")
const frameUrl2 = cameraFrame(320, 180, 1).toDataURL("image/png")

/** a room scan: floor, four walls, two boxes and a pillar, every 12 cm */
function roomCloud(): Float32Array {
    const points: number[] = []
    const step = 0.12
    for (let x = -9; x <= 9; x += step) {
        for (let y = -5.5; y <= 5.5; y += step * 2) {
            points.push(x, y, 0)
        }
    }
    for (let z = 0; z <= 2.4; z += step) {
        for (let x = -9; x <= 9; x += step) {
            points.push(x, -5.5, z, x, 5.5, z)
        }
        for (let y = -5.5; y <= 5.5; y += step) {
            points.push(-9, y, z, 9, y, z)
        }
    }
    const box = (cx: number, cy: number, sx: number, sy: number, sz: number) => {
        for (let z = 0; z <= sz; z += step) {
            for (let a = -sx / 2; a <= sx / 2; a += step) {
                points.push(cx + a, cy - sy / 2, z, cx + a, cy + sy / 2, z)
            }
            for (let b = -sy / 2; b <= sy / 2; b += step) {
                points.push(cx - sx / 2, cy + b, z, cx + sx / 2, cy + b, z)
            }
        }
    }
    box(-3, 2, 1.2, 0.8, 0.9)
    box(4, -2.5, 0.6, 0.6, 1.6)
    box(1, 3.6, 2.4, 0.5, 1.1)
    return new Float32Array(points)
}

const CLOUD = roomCloud()

/** a binary playback packet: u32 header length, the JSON header (padded so the payload is 4-byte aligned), payload */
function packet(header: Record<string, unknown>, payload: Uint8Array): ArrayBuffer {
    let text = JSON.stringify(header)
    while ((4 + text.length) % 4) {
        text += " "
    }
    const head = new TextEncoder().encode(text)
    const out = new Uint8Array(4 + head.length + payload.length)
    new DataView(out.buffer).setUint32(0, head.length, true)
    out.set(head, 4)
    out.set(payload, 4 + head.length)
    return out.buffer
}

function cloudPayload(): Uint8Array {
    const n = CLOUD.length / 3
    const bytes = new Uint8Array(n * 13)
    bytes.set(new Uint8Array(CLOUD.buffer), 0)
    for (let i = 0; i < n; i++) {
        bytes[n * 12 + i] = Math.round(((CLOUD[i * 3 + 2] / 2.4) * 200 + 40) % 256)
    }
    return bytes
}

function imagePayload(width: number, height: number): Uint8Array {
    const data = cameraFrame(width, height).getContext("2d")!.getImageData(0, 0, width, height).data
    const rgb = new Uint8Array(width * height * 3)
    for (let i = 0; i < width * height; i++) {
        rgb.set(data.subarray(i * 4, i * 4 + 3), i * 3)
    }
    return rgb
}

const stamp = (t: number) => ({ sec: Math.floor(t), nsec: Math.round((t % 1) * 1e9) })
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 }
/** where the robot stands (x, y, heading): in the room, facing the boxes, so the followed view shows the scan */
const ROBOT = [-3, 0, 0]

/** the TF tree at time t: world → odom → base_link (on the route) → lidar_link, camera_link */
function tfMessage(t: number): Uint8Array {
    const [x, y, yaw] = ROBOT
    const edge = (parent: string, child: string, translation: number[], rotation = IDENTITY) => ({
        header: { seq: 0, stamp: stamp(t), frame_id: parent },
        child_frame_id: child,
        transform: { translation: { x: translation[0], y: translation[1], z: translation[2] }, rotation },
    })
    const transforms = [
        edge("world", "odom", [0, 0, 0]),
        edge("odom", "base_link", [x, y, 0.3], { x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) }),
        edge("base_link", "lidar_link", [0.1, 0, 0.25]),
        edge("base_link", "camera_link", [0.3, 0, 0.1]),
    ]
    return encodeLcm("tf2_msgs.TFMessage", { transforms_length: transforms.length, transforms })
}

function poseMessage(t: number): Uint8Array {
    const [x, y] = ROBOT
    return encodeLcm("geometry_msgs.PoseStamped", {
        header: { seq: 0, stamp: stamp(t), frame_id: "world" },
        pose: { position: { x, y, z: 0.3 }, orientation: IDENTITY },
    })
}

/** The Replayer's playback socket: answers each "at" with the subscribed cloud and camera streams, then "done". */
class FakeReplaySocket extends EventTarget {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSING = 2
    static CLOSED = 3
    readyState = 0
    binaryType = "arraybuffer"
    onopen: ((e: Event) => void) | null = null
    onclose: ((e: Event) => void) | null = null
    onmessage: ((e: MessageEvent) => void) | null = null
    onerror: ((e: Event) => void) | null = null
    #subs = new Map<number, { stream: string; as: string }>()
    #seq = 0
    constructor(readonly url: string, opens = true) {
        super()
        // every other socket (the zenoh-gateway) stays connecting, quietly, so nothing reconnects or times out
        queueMicrotask(() => {
            if (!opens) {
                return
            }
            this.readyState = 1
            this.onopen?.(new Event("open"))
        })
    }
    #emit(data: string | ArrayBuffer) {
        queueMicrotask(() => this.onmessage?.(new MessageEvent("message", { data })))
    }
    send(text: string) {
        if (this.readyState !== 1) {
            return
        }
        const message = JSON.parse(text)
        if (message.op === "sub") {
            this.#subs.set(message.id, { stream: message.stream, as: message.as })
        } else if (message.op === "unsub") {
            this.#subs.delete(message.id)
        } else if (message.op === "at") {
            for (const [id, sub] of this.#subs) {
                const base = { s: id, t: message.t, i: ++this.#seq, q: "full" }
                if (sub.as === "cloud") {
                    const n = CLOUD.length / 3
                    this.#emit(packet({ ...base, k: "cloud", n, frame: "world", source: n }, cloudPayload()))
                } else if (sub.as === "lcm" && sub.stream === "tf") {
                    this.#emit(packet(base, tfMessage(message.t)))
                } else if (sub.as === "lcm" && sub.stream === "odom") {
                    this.#emit(packet(base, poseMessage(message.t)))
                } else if (sub.as === "image") {
                    const [w, h] = [320, 180]
                    this.#emit(
                        packet({ ...base, k: "image", w, h, enc: "rgb8", frame: "camera_link" }, imagePayload(w, h)),
                    )
                }
            }
            this.#emit(JSON.stringify({ op: "done", seq: message.seq }))
        }
    }
    close() {
        this.readyState = 3
    }
}

export function installStubs() {
    const realFetch = globalThis.fetch
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href)
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
        // the page's own built files (fonts, chunks) and Desktop's theme still load; nothing else leaves the page
        if (url.origin === location.origin && !/\/api\//.test(url.pathname) && !/\/gateways\//.test(url.pathname)) {
            return realFetch(input, init)
        }
        return Promise.resolve(answer(method, url))
    }
    globalThis.WebSocket = function (url: string | URL) {
        const href = String(url)
        return new FakeReplaySocket(href, /\/api\/replay\/[^/]+\/ws/.test(href))
    } as unknown as typeof WebSocket
    Object.assign(globalThis.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })
    globalThis.EventSource = class {
        readyState = 0
        close() {}
        addEventListener() {}
        removeEventListener() {}
    } as unknown as typeof EventSource
    // the URLs <img> and CSS backgrounds load from: a drawn frame instead of the backend's
    api.thumbnailUrl = () => frameUrl
    api.driveThumbnailUrl = () => frameUrl2
    replayApi.frameUrl = () => frameUrl
}
