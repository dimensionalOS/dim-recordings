// A clip of a recording as one file anyone can open. The data is the recording's spatial preview
// (recordings/cloud_preview.ts, the `dimos-spatial-preview-v2` the cloud console's inspector plays) cut to the chosen
// seconds with every scan, pose and camera frame in them; the page is that inspector (frontend/share/, built to
// dist/share/player.html). What goes to a stranger is only what this file lets through: no file name or path, no
// dates, no topic names, no message from outside those seconds, not where on its map the robot was (the cut counts
// places from its own start, and of the lidar it holds what lay within CUT_REACH of the robot), and camera pictures
// and a title only when asked for.
import { CUT_REACH, PREVIEW_BAND, type PreviewOptions } from "../recordings/cloud_preview.ts"
import { stillPng, unpack } from "./still.ts"

export const CLIP_SECONDS = 10
/** the longest clip: past it CLIP_MAX_BYTES takes too much (30 s of a Go2's office walk kept 1 picture in 4) */
export const CLIP_MAX_SECONDS = 20
/**
 * the whole file stays under 15 MB; the page itself is under 1 MB of it. Seconds that hold more lose every second
 * camera picture until they fit, then scans the same way (cloud_preview.ts): ten seconds of that walk, with 14 pictures
 * a second, are whole, and twenty keep 7 a second
 */
export const CLIP_MAX_BYTES = 12 * 1024 * 1024
/** more scans or frames than a clip can hold: all of them (a number, because the options cross a process as JSON) */
const EVERY = 100_000
const FORMAT = "dimos-spatial-preview-v2"
/** where the page keeps the clip: a JSON script, which a browser never runs */
const DATA = /(<script type="application\/json" id="clip-data">)[\s\S]*?(<\/script>)/
/** where the built page keeps the model of a Go2 (frontend/share/robots/go2.json): a clip of any other robot loses it */
const ROBOT = /(<script type="application\/json" id="clip-robot">)[\s\S]*?(<\/script>)/
/** what the page shows where its scripts don't run: a heading for the title, and a picture (still.ts) */
const STILL_TITLE = /<h1 id="clip-still-title" hidden><\/h1>/
const STILL_PICTURE = /(<img id="clip-still-picture")/
const STILL_LINE = /(<p id="clip-still-line">)[\s\S]*?(<\/p>)/
/** that line for a clip of a camera alone: it has nothing to draw a picture of */
const NO_MAP = "A clip of a robot's camera, recorded with dimOS. It has no map and no path, so there is no picture " +
    "of it here. To play it, open the file in a browser on a computer."
const PAGE_TITLE = /<title>[^<]*<\/title>/
/** the longest title, in characters */
export const CLIP_TITLE_MAX = 80

export type ClipRequest = {
    /** where it starts: seconds on the recording's clock */
    start: number
    seconds: number
    /** camera pictures can show people and homes: only when asked for */
    camera: boolean
    /** what the sender calls it (clipTitle): in the file only when they typed one */
    title?: string
}

/**
 * A title as it goes into a file: one line of at most CLIP_TITLE_MAX characters, without control characters or the
 * marks that turn the direction of the text around it. "" for no title.
 */
export function clipTitle(value: unknown): string {
    if (typeof value !== "string") {
        return ""
    }
    // \p{Cc}: control characters; the rest turn the direction of text or break its line
    const line = value.replace(/[\p{Cc}\u200e\u200f\u2028-\u202e\u2066-\u2069]+/gu, " ").replace(/\s+/g, " ").trim()
    return [...line].slice(0, CLIP_TITLE_MAX).join("").trim()
}

/** the robots a clip draws as themselves, because the page is built with a model of them; any other is a pointer */
export type ClipRobot = "go2"

/**
 * Which of them a recording is of, or null. The evidence is the Replayer's (frontend/src/replay/robot_kind.ts): the
 * recording's TF frames by its rule for a Go2, then its name. A name counts only where go2 is a word of its own, so
 * chicago2.db is no Go2's.
 */
export function clipRobot(name: string, frames: Iterable<string> = []): ClipRobot | null {
    for (const frame of frames) {
        if (/^go2_|^(FL|FR|RL|RR)_(hip|thigh|calf|foot)$/.test(frame.replace(/^\/+/, "").split("/").pop()!)) {
            return "go2"
        }
    }
    return /(?<![a-z0-9])go2(?![a-z0-9])/.test(name.toLowerCase()) ? "go2" : null
}

type Timed = { t: number }
export type Clip = {
    format: typeof FORMAT
    /** the sender's title, when they gave one */
    title?: string
    duration_s: number
    origin: number[]
    scale: number
    /** the size of the cubes the points are drawn as: every point is the centre of one */
    voxel?: number
    bounds: number[][]
    streams: Record<string, { name: string; count: number }>
    /** [t, x, y, z, yaw] */
    trajectory: number[][]
    /** base64 int16 xyz, `scale` metres around `origin` */
    map: string
    scans: (Timed & { points: string })[]
    camera: (Timed & { jpeg: string })[]
    thumb: number | null
    joy: never[]
    /**
     * the recording's lidar isn't in the clip: none of it lay within reach of the robot's path, or it is in a frame
     * that tf doesn't place on that path
     */
    lidar_off_path?: true
}

/** the map's voxels: half the cloud preview's, so walls and furniture read as surfaces in a file made to be looked at */
const CLIP_VOXEL = 0.05

/** a clip's clock counts milliseconds: a cut that ends one after a message still holds it */
const TICK = 0.001

/**
 * The seconds a clip is cut from, inside the recording (`first` and `last`: when its first and its last message were
 * recorded): a clip that would begin before it begins with it, one that would reach its end or run past it ends with
 * its last message, and one longer than the recording is all of it, so no clip plays on where nothing is left. null
 * when the seconds asked for don't touch the recording.
 */
export function clipWindow(request: ClipRequest, first: number, last: number): ClipRequest | null {
    const { start, seconds } = request
    if (!(first <= last) || start > last || start + seconds <= first) {
        return null
    }
    if (last === first) {
        // a recording of one moment: the clip begins with it and keeps the length asked for
        return { ...request, start: first }
    }
    // a cut is [start, start + seconds): one that holds the last message ends a tick after it
    const end = last + TICK
    const length = seconds >= last - first ? end - first : seconds
    const from = start + length > last - TICK ? end - length : start
    return { ...request, start: Math.max(first, from), seconds: length }
}

/** How the preview is cut for a clip. */
export function previewOptions({ start, seconds, camera }: ClipRequest): PreviewOptions {
    return {
        window: [start, start + seconds],
        frames: EVERY,
        camera: camera ? "full" : false,
        maxBytes: CLIP_MAX_BYTES,
        voxel: CLIP_VOXEL,
    }
}

const number = (value: unknown, digits = 3) => {
    const n = Number(value)
    return Number.isFinite(n) ? Math.round(n * 10 ** digits) / 10 ** digits : 0
}
const numbers = (list: unknown, digits = 3) => Array.isArray(list) ? list.map((value) => number(value, digits)) : []
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const packed = (value: unknown) => typeof value === "string" && BASE64.test(value) ? value : ""

function bytesOf(base64: string): Uint8Array {
    const text = atob(base64)
    const bytes = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) {
        bytes[i] = text.charCodeAt(i)
    }
    return bytes
}

function base64Of(bytes: Uint8Array): string {
    let text = ""
    for (let i = 0; i < bytes.length; i += 0x8000) {
        text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    }
    return btoa(text)
}

/**
 * A JPEG with only what draws the picture: its tables, frame and scans. Everything a camera or an encoder adds on the
 * side is dropped: EXIF (serial numbers, GPS, a thumbnail of the uncropped shot), XMP, ICC profiles, comments, and
 * any bytes after the end of the image. null when it isn't a JPEG this can walk to its end.
 */
export function cleanJpeg(data: Uint8Array): Uint8Array | null {
    if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) {
        return null
    }
    const out = new Uint8Array(data.length)
    out.set([0xff, 0xd8])
    let to = 2
    let at = 2
    let scans = 0
    while (at + 1 < data.length) {
        if (data[at] !== 0xff) {
            return null
        }
        const marker = data[at + 1]
        if (marker === 0xff) {
            at++ // fill bytes before a marker
            continue
        }
        if (marker === 0xd9) {
            if (!scans) {
                return null
            }
            out.set([0xff, 0xd9], to)
            return out.slice(0, to + 2)
        }
        if (at + 3 >= data.length) {
            return null
        }
        const length = (data[at + 2] << 8) | data[at + 3]
        const end = at + 2 + length
        if (length < 2 || end > data.length) {
            return null
        }
        // tables (DQT, DHT, DRI, DAC), the frame (SOF) and scans (SOS) stay; APPn, COM and reserved markers go, but for
        // the 14-byte Adobe tag, which only says how the colours are stored
        const adobe = marker === 0xee && length === 14 && data[at + 4] === 0x41 && data[at + 5] === 0x64 &&
            data[at + 6] === 0x6f && data[at + 7] === 0x62 && data[at + 8] === 0x65
        const keep = (marker >= 0xc0 && marker <= 0xcf) || marker === 0xdb || marker === 0xdd || marker === 0xda ||
            adobe
        if (keep) {
            out.set(data.subarray(at, end), to)
            to += end - at
        }
        at = end
        if (marker === 0xda) {
            // the scan's data runs to the next marker (FF00 is a stuffed FF, FFD0-FFD7 are restarts inside it)
            scans++
            const from = at
            while (at + 1 < data.length) {
                if (data[at] === 0xff && data[at + 1] !== 0x00 && !(data[at + 1] >= 0xd0 && data[at + 1] <= 0xd7)) {
                    break
                }
                at++
            }
            if (at + 1 >= data.length) {
                return null
            }
            out.set(data.subarray(from, at), to)
            to += at - from
        }
    }
    return null
}

/** times that are inside the clip, in order */
function inClip<T extends Timed>(list: T[], seconds: number): T[] {
    return list.filter((item) => item.t >= 0 && item.t <= seconds).sort((a, b) => a.t - b.t)
}

/** what seconds get that leave a clip nothing to show: `why` says what they do hold, and why none of it is shown */
const nothingLeft = (...why: string[]) =>
    ["nothing in those seconds is left to show", why.filter(Boolean).join(", and ")].filter(Boolean).join(": ")

/**
 * A cut preview made ready to hand to a stranger: only the fields the player draws, rebuilt one by one (so a field the
 * preview gains later, a start date say, doesn't ride along), stream names replaced by what they are, no joystick,
 * every picture through cleanJpeg, and nothing timed outside the clip. Seconds that leave it nothing to show have no
 * clip: NoClip, with a line that is true of them (what their lidar holds within reach is all outside the heights a
 * preview keeps, their camera pictures aren't JPEGs that can be read, or pictures are off).
 */
// deno-lint-ignore no-explicit-any -- a preview as JSON
export function clipOf(preview: Record<string, any>, request: ClipRequest): Clip {
    if (preview?.format !== FORMAT) {
        throw new Error("not a spatial preview")
    }
    const seconds = request.seconds
    // deno-lint-ignore no-explicit-any
    const list = (value: unknown): any[] => Array.isArray(value) ? value : []
    const timed = inClip(
        list(preview.scans).map((scan) => ({ t: number(scan?.t), points: packed(scan?.points) })),
        seconds,
    )
    const scans = timed.filter((scan) => scan.points)
    const camera = !request.camera ? [] : inClip(
        list(preview.camera).flatMap((shot) => {
            const jpeg = cleanJpeg(bytesOf(packed(shot?.jpeg)))
            return jpeg ? [{ t: number(shot?.t), jpeg: base64Of(jpeg) }] : []
        }),
        seconds,
    )
    const trajectory = list(preview.trajectory).map((pose) => numbers(pose).slice(0, 5))
        .filter((pose) => pose.length === 5 && pose[0] >= 0 && pose[0] <= seconds)
        .sort((a, b) => a[0] - b[0])
    const streams: Clip["streams"] = {}
    if (scans.length) {
        streams.lidar = { name: "lidar", count: scans.length }
    }
    if (camera.length) {
        streams.camera = { name: "camera", count: camera.length }
    }
    if (trajectory.length) {
        streams.odom = { name: "odometry", count: trajectory.length }
    }
    const title = clipTitle(request.title)
    const clip: Clip = {
        format: FORMAT,
        ...(title ? { title } : {}),
        duration_s: number(seconds),
        origin: numbers(preview.origin, 4).slice(0, 3),
        scale: number(preview.scale, 6),
        ...(number(preview.voxel) > 0 ? { voxel: number(preview.voxel) } : {}),
        bounds: list(preview.bounds).slice(0, 2).map((corner) => numbers(corner, 2).slice(0, 3)),
        streams,
        trajectory,
        map: packed(preview.map),
        scans,
        camera,
        thumb: camera.length ? camera.length >> 1 : null,
        joy: [],
        ...(preview.lidar_off_path === true && !scans.length ? { lidar_off_path: true as const } : {}),
    }
    // lidar that is all out of reach is inReach's to refuse (lidar_off_path); anything else that leaves nothing is here
    if (!clip.map && !scans.length && !trajectory.length && !camera.length && !clip.lidar_off_path) {
        const [under, over] = PREVIEW_BAND
        const shots = inClip(list(preview.camera).map((shot) => ({ t: number(shot?.t) })), seconds)
        throw new NoClip(nothingLeft(
            timed.length
                ? `no lidar point within ${CUT_REACH} m lies between ${-under} m under and ${over} m over where ` +
                    "the clip would start"
                : "",
            request.camera
                ? shots.length ? "the camera's pictures can't be read" : ""
                : preview.streams?.camera
                ? "camera pictures are off"
                : "",
        ))
    }
    return clip
}

/** What a clip holds, for the list shown before it is saved and for scripts: counts and bytes, nothing else. */
export function contentsOf(clip: Clip) {
    const points = (base64: string) => Math.floor(base64.length * 3 / 4 / 6)
    const size = (base64: string) => Math.floor(base64.length * 3 / 4)
    return {
        seconds: clip.duration_s,
        mapPoints: points(clip.map),
        scans: clip.scans.length,
        scanPoints: clip.scans.reduce((sum, scan) => sum + points(scan.points), 0),
        poses: clip.trajectory.length,
        cameraFrames: clip.camera.length,
        cameraBytes: clip.camera.reduce((sum, shot) => sum + size(shot.jpeg), 0),
        ...(clip.lidar_off_path ? { lidar: "left out, it doesn't fit the robot's path" } : {}),
    }
}

/** the fastest a robot gets away from where its clip starts, m/s: twice what a Go2 runs or a dimOS drone flies */
const FASTEST = 10

/** how much further than that two poses in a row may lie apart, metres: an estimate of where a robot stands jitters */
const JITTER = 2

/** There is no clip of those seconds; the message says why. */
export class NoClip extends Error {}

/** what seconds get that hold lidar and nothing else, and none of the lidar within reach of where they start */
export const NOWHERE = `nothing says where the robot was, and no lidar lies within ${CUT_REACH} m of where the clip ` +
    "would start"

/**
 * The last look at a clip before it is a file. Its places count from where it starts, so none of them lies further
 * off than a robot gets in its seconds, plus what its lidar reaches, and no pose further from the one before it than
 * a robot gets in the time between the two. A number that does comes from the recording's own map (its poses jump
 * there: a robot that finds its place on the map, say), and the file would say where the robot was: NoClip.
 */
function inReach(clip: Clip) {
    if (clip.lidar_off_path && !clip.trajectory.length && !clip.camera.length) {
        throw new NoClip(NOWHERE)
    }
    const refuse = (metres: number, from: string, seconds: number) => {
        throw new NoClip(
            `a place in those seconds lies ${Math.round(metres).toLocaleString("en-US")} m from ${from}, further ` +
                `than a robot gets in ${seconds} s (poses that jump do this): the file would say where on its map ` +
                "the robot was",
        )
    }
    const limit = FASTEST * clip.duration_s + CUT_REACH
    const places = [clip.origin, ...clip.bounds, ...clip.trajectory.map((pose) => pose.slice(1, 4))].flat()
    let far = places.reduce((most, place) => Math.max(most, Math.abs(place)), 0)
    for (const points of [clip.map, ...clip.scans.map((scan) => scan.points)]) {
        far = unpack(points, clip.origin, clip.scale).reduce((most, place) => Math.max(most, Math.abs(place)), far)
    }
    if (!(far <= limit)) {
        refuse(far, "where the clip starts", +clip.duration_s.toFixed(1))
    }
    clip.trajectory.slice(1).forEach((pose, i) => {
        const [t, x, y, z] = clip.trajectory[i]
        const step = Math.hypot(pose[1] - x, pose[2] - y, pose[3] - z)
        if (!(step <= FASTEST * (pose[0] - t) + JITTER)) {
            refuse(step, "the pose before it", +(pose[0] - t).toFixed(2))
        }
    })
}

const escaped = (text: string) =>
    text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

/**
 * The one file: the built player page with the clip in its data script, the model of the clip's robot or none (a clip
 * without poses draws no robot), and for where its scripts don't run a picture of the clip (still.ts; a clip of a
 * camera alone has nothing to draw one of, and says so) and the title, if it has one. Only of a clip whose places are
 * all within reach of its start (inReach): any other throws NoClip.
 */
export function clipHtml(page: string, clip: Clip, robot: ClipRobot | null = null): string {
    if (![DATA, ROBOT, STILL_TITLE, STILL_PICTURE, STILL_LINE, PAGE_TITLE].every((place) => place.test(page))) {
        throw new Error("the clip player page has no place for a clip")
    }
    inReach(clip)
    // "<" never appears raw, so nothing in the data can end the script or start a comment
    const json = JSON.stringify(clip).replaceAll("<", "\\u003c")
    const title = clip.title ? escaped(clip.title) : ""
    const still = clip.map || clip.trajectory.length ? `data:image/png;base64,${base64Of(stillPng(clip))}` : ""
    // replaced as functions: a title or a clip may hold `$&` and friends, which a replacement string would expand
    return page
        .replace(PAGE_TITLE, (all) => title ? `<title>${title} · dimOS</title>` : all)
        .replace(STILL_TITLE, (all) => title ? `<h1 id="clip-still-title">${title}</h1>` : all)
        .replace(STILL_PICTURE, (_all, open: string) => still ? `${open} src="${still}"` : `${open} hidden`)
        .replace(STILL_LINE, (all, open: string, close: string) => still ? all : open + NO_MAP + close)
        .replace(
            ROBOT,
            (all, open: string, close: string) =>
                robot === "go2" && clip.trajectory.length ? all : `${open}null${close}`,
        )
        .replace(DATA, (_all, open: string, close: string) => open + json + close)
}

/** The clip inside a saved file (what the page itself reads). */
export function clipIn(html: string): Clip {
    const found = html.match(DATA)
    if (!found) {
        throw new Error("not a clip file")
    }
    return JSON.parse(found[0].slice(found[1].length, -found[2].length))
}
