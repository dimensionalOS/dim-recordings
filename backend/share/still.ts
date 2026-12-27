// The picture a clip shows where its scripts don't run (an iPhone shows an HTML attachment that way): the clip's map
// from above in the player's height colours, the robot's path over it and the robot where the clip starts. Drawn from
// the clip alone, without a browser, as a PNG with nothing but its pixels in it; nothing of the camera is in it.
import { crc32, deflateSync } from "node:zlib"
import type { Clip } from "./clip.ts"

export const STILL_SIZE = [1200, 750]
/** the player's height colours: frontend/share/inspector.js HEIGHT_RAMP and FLOOR_BAND (tests/share_test.ts holds
 * these to that file) */
export const HEIGHT_RAMP: [number, string][] = [[0, "#6f15b3"], [1 / 3, "#1b54f8"], [2 / 3, "#1cd0f2"], [1, "#90f690"]]
export const FLOOR_BAND = 0.12
/** the stage, the path and the robot, as the page draws them */
const STAGE = "#070a12"
const PATH = "#ffd166"
const ROBOT = "#ffffff"
/** steps of the ramp in the picture's palette */
const LEVELS = 96
const MARGIN = 48
/** the most pixels a metre gets: a small room doesn't become a few huge squares */
const ZOOM_MOST = 240
/** the robot's pointer, as the player draws a robot it has no model of: tip, left wing, notch, right wing (metres) */
const POINTER = [[0.44, 0], [-0.3, 0.3], [-0.14, 0], [-0.3, -0.3]]

const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))

/** base64 of int16 x, y, z in steps of `scale` around `origin`, as metres (none when it isn't base64) */
export function unpack(base64: string, origin: number[], scale: number): Float32Array {
    let text = ""
    try {
        text = atob(base64)
    } catch {
        // a clip made by hand: its picture has no map
    }
    const bytes = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) {
        bytes[i] = text.charCodeAt(i)
    }
    const view = new DataView(bytes.buffer)
    const points = new Float32Array(Math.floor(bytes.length / 6) * 3)
    for (let i = 0; i < points.length; i++) {
        points[i] = origin[i % 3] + view.getInt16(i * 2, true) * scale
    }
    return points
}

/** where the bulk of the map is along an axis, as the player finds it: the q-th of every third point */
function quantile(points: Float32Array, axis: number, q: number): number {
    const values: number[] = []
    for (let i = axis; i < points.length; i += 9) {
        values.push(points[i])
    }
    values.sort((a, b) => a - b)
    return values.length ? values[Math.floor(q * (values.length - 1))] : 0
}

/** The ramp's colour for a share of the way up it, as [r, g, b]. */
export function heightColor(t: number): number[] {
    let k = 1
    while (k < HEIGHT_RAMP.length - 1 && t > HEIGHT_RAMP[k][0]) {
        k++
    }
    const [a, low] = HEIGHT_RAMP[k - 1]
    const [b, high] = HEIGHT_RAMP[k]
    const from = rgb(low)
    const to = rgb(high)
    return from.map((value, i) => Math.round(value + (to[i] - value) * Math.min(1, Math.max(0, (t - a) / (b - a)))))
}

function chunk(type: string, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    out.set(new TextEncoder().encode(type), 4)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
    return out
}

/** A PNG of palette indexes, one byte a pixel: its header, palette and pixels, and no other chunk. */
export function png(width: number, height: number, palette: number[][], pixels: Uint8Array): Uint8Array {
    const header = new Uint8Array(13)
    const view = new DataView(header.buffer)
    view.setUint32(0, width)
    view.setUint32(4, height)
    header.set([8, 3, 0, 0, 0], 8) // 8 bits, palette, no interlace
    const rows = new Uint8Array((width + 1) * height) // each row after a 0: no filter
    for (let y = 0; y < height; y++) {
        rows.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1)
    }
    const parts = [
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", header),
        chunk("PLTE", new Uint8Array(palette.flat())),
        chunk("IDAT", new Uint8Array(deflateSync(rows, { level: 9 }))),
        chunk("IEND", new Uint8Array(0)),
    ]
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let at = 0
    for (const part of parts) {
        out.set(part, at)
        at += part.length
    }
    return out
}

/** The clip's map from above with its path and where the robot starts, as a PNG. */
export function stillPng(clip: Clip): Uint8Array {
    const [width, height] = STILL_SIZE
    const points = clip.map ? unpack(clip.map, clip.origin, clip.scale) : new Float32Array(0)
    const path = clip.trajectory
    // what is in the picture: the bulk of the map (not its stray far returns) and all of the path
    const lo = points.length ? [quantile(points, 0, 0.02), quantile(points, 1, 0.02)] : [Infinity, Infinity]
    const hi = points.length ? [quantile(points, 0, 0.98), quantile(points, 1, 0.98)] : [-Infinity, -Infinity]
    for (const pose of path) {
        for (const axis of [0, 1]) {
            lo[axis] = Math.min(lo[axis], pose[1 + axis])
            hi[axis] = Math.max(hi[axis], pose[1 + axis])
        }
    }
    if (!Number.isFinite(lo[0])) {
        lo.fill(-1)
        hi.fill(1)
    }
    // the picture is wider than tall, so a map that is longer along y is turned a quarter (turned, never mirrored)
    const turned = hi[1] - lo[1] > hi[0] - lo[0]
    const across = (x: number, y: number) => turned ? y : x
    const up = (x: number, y: number) => turned ? -x : y
    const corners = [across(lo[0], lo[1]), across(hi[0], hi[1]), up(lo[0], lo[1]), up(hi[0], hi[1])]
    const middle = [(corners[0] + corners[1]) / 2, (corners[2] + corners[3]) / 2]
    const span = [Math.abs(corners[1] - corners[0]), Math.abs(corners[3] - corners[2])]
    const zoom = Math.min(
        (width - 2 * MARGIN) / Math.max(span[0], 1),
        (height - 2 * MARGIN) / Math.max(span[1], 1),
        ZOOM_MOST,
    )
    const column = (x: number, y: number) => width / 2 + (across(x, y) - middle[0]) * zoom
    const row = (x: number, y: number) => height / 2 - (up(x, y) - middle[1]) * zoom

    // palette: 0 the stage, then the ramp, then the path and the robot
    const palette = [rgb(STAGE)]
    for (let level = 0; level < LEVELS; level++) {
        palette.push(heightColor(level / (LEVELS - 1)))
    }
    const pathColor = palette.push(rgb(PATH)) - 1
    const robotColor = palette.push(rgb(ROBOT)) - 1
    const pixels = new Uint8Array(width * height)
    const block = (px: number, py: number, side: number, color: number) => {
        const left = Math.round(px - side / 2)
        const top = Math.round(py - side / 2)
        for (let y = Math.max(0, top); y < Math.min(height, top + side); y++) {
            pixels.fill(color, y * width + Math.max(0, left), y * width + Math.max(0, Math.min(width, left + side)))
        }
    }

    // the map, low points first so that what is seen from above is what is on top; coloured as the player colours it
    const floor = points.length ? quantile(points, 2, 0.03) : 0
    const top = Math.min(3, Math.max(1, quantile(points, 2, 0.995) - floor))
    // a point's square is its voxel rounded up to whole pixels, so that neighbours leave no gap
    const side = Math.min(13, Math.max(1, Math.ceil((clip.voxel ?? 0.1) * zoom)))
    const levels: number[][] = Array.from({ length: LEVELS }, () => [])
    for (let i = 0; i < points.length; i += 3) {
        const t = Math.min(1, Math.max(0, (points[i + 2] - floor - FLOOR_BAND) / (top - FLOOR_BAND)))
        levels[Math.round(t * (LEVELS - 1))].push(i)
    }
    levels.forEach((level, index) => {
        for (const i of level) {
            block(column(points[i], points[i + 1]), row(points[i], points[i + 1]), side, 1 + index)
        }
    })

    // the path, three pixels wide
    for (let i = 1; i < path.length; i++) {
        const from = [column(path[i - 1][1], path[i - 1][2]), row(path[i - 1][1], path[i - 1][2])]
        const to = [column(path[i][1], path[i][2]), row(path[i][1], path[i][2])]
        const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) * 2))
        for (let step = 0; step <= steps; step++) {
            const f = step / steps
            block(from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f, 3, pathColor)
        }
    }

    // the robot where the clip starts: the pointer, at least 30 pixels long, with a dark edge so it shows on any colour
    if (path.length) {
        const [, x, y, , yaw] = path[0]
        const size = Math.max(1, 30 / (0.74 * zoom))
        const outline = (grow: number) =>
            POINTER.map(([forward, left]) => {
                const wx = x + (forward * Math.cos(yaw) - left * Math.sin(yaw)) * size * grow
                const wy = y + (forward * Math.sin(yaw) + left * Math.cos(yaw)) * size * grow
                return [column(wx, wy), row(wx, wy)]
            })
        const fill = (corners: number[][], color: number) => {
            const rows = corners.map((corner) => corner[1])
            for (
                let py = Math.max(0, Math.floor(Math.min(...rows)));
                py <= Math.min(height - 1, Math.max(...rows));
                py++
            ) {
                // where this row crosses the outline: filled between each pair of crossings
                const crossings: number[] = []
                corners.forEach(([x1, y1], k) => {
                    const [x2, y2] = corners[(k + 1) % corners.length]
                    if ((y1 <= py + 0.5) !== (y2 <= py + 0.5)) {
                        crossings.push(x1 + (x2 - x1) * (py + 0.5 - y1) / (y2 - y1))
                    }
                })
                crossings.sort((a, b) => a - b)
                for (let k = 0; k + 1 < crossings.length; k += 2) {
                    const from = Math.max(0, Math.round(crossings[k]))
                    pixels.fill(
                        color,
                        py * width + from,
                        py * width + Math.max(from, Math.min(width, Math.round(crossings[k + 1]))),
                    )
                }
            }
        }
        fill(outline(1.35), 0)
        fill(outline(1), robotColor)
    }
    return png(width, height, palette, pixels)
}
