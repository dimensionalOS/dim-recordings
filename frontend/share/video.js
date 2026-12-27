// The clip as a video, for where a page can't go (a post, a chat): the stage as the player shows it, drawn frame by
// frame at the clip's own times, with the camera's picture, the title and the dimOS mark over it, encoded as H.264 by
// the browser itself (WebCodecs) and wrapped as an MP4 (mp4.js). Each frame is drawn for its own moment, not filmed
// off the screen, so a slow machine makes the same video more slowly. Nothing is fetched. A browser that has no
// encoder for pages gets an error that says so: no other kind of file is made instead.
import { mp4 } from "./mp4.js"

export const VIDEO = { width: 1280, height: 720, fps: 30, bitrate: 6_000_000 }
/** H.264 profiles to ask for, plainest first: Constrained Baseline has no frame reordering, so every player takes it */
const CODECS = ["avc1.42E01F", "avc1.42001F", "avc1.4D401F", "avc1.64001F"]

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** Why this browser can't make the video, or "" when it can. */
export function videoTrouble() {
    if (typeof VideoEncoder === "function" && typeof VideoFrame === "function") {
        return ""
    }
    return globalThis.isSecureContext === false
        ? "This browser only encodes video on a page it trusts: open Recordings on the computer it runs on " +
            "(or over https), or use Safari."
        : "This browser can't make an MP4: it has no H.264 encoder for pages (WebCodecs)."
}

/** The encoder settings this browser takes, or null. */
async function encoderConfig() {
    for (const codec of CODECS) {
        const config = {
            codec,
            width: VIDEO.width,
            height: VIDEO.height,
            bitrate: VIDEO.bitrate,
            framerate: VIDEO.fps,
            latencyMode: "quality",
            avc: { format: "avc" },
        }
        try {
            if ((await VideoEncoder.isConfigSupported(config)).supported) {
                return config
            }
        } catch {
            // an encoder that doesn't know the question: the next profile
        }
    }
    return null
}

/** how long a camera picture stays up when no newer one comes, seconds: an older one says nothing about this moment */
export const PICTURE_LASTS = 1

/**
 * Which of the camera's pictures a frame at `t` shows: the last one taken by then, while it is no older than
 * PICTURE_LASTS (-1: none yet, or none since). Never the nearest, as on the page, which can be one the camera took a
 * moment later. `times` ascend.
 */
export function pictureAt(times, t) {
    let low = 0
    let high = times.length
    while (low < high) {
        const middle = (low + high) >> 1
        if (times[middle] <= t) {
            low = middle + 1
        } else {
            high = middle
        }
    }
    return low && t - times[low - 1] > PICTURE_LASTS ? -1 : low - 1
}

/** The camera's pictures as bitmaps, decoded one at a time as the video comes to them. */
function pictures(clip) {
    const times = clip.camera.map((shot) => shot.t)
    let shown = -1
    let bitmap = null
    return {
        /** the picture a frame at t shows (pictureAt), or null when it shows none */
        async at(t) {
            const now = pictureAt(times, t)
            if (now === -1) {
                return null
            }
            if (now !== shown) {
                bitmap?.close()
                const bytes = Uint8Array.from(atob(clip.camera[now].jpeg), (c) => c.charCodeAt(0))
                bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }))
                shown = now
            }
            return bitmap
        },
        close: () => bitmap?.close(),
    }
}

/** What lies over the stage in every frame: the camera's picture top right, the title and the mark bottom left. */
function overlay(context, picture, title) {
    const { width, height } = VIDEO
    if (picture) {
        // as on the page: two fifths of the width, in the picture's own shape, with a hairline around it
        const w = Math.round(width * 0.4)
        const h = Math.round(w * picture.height / picture.width)
        const [x, y] = [width - w - 16, 16]
        context.drawImage(picture, x, y, w, h)
        context.strokeStyle = "rgba(255, 255, 255, 0.28)"
        context.lineWidth = 1
        context.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
    }
    // a soft shade behind the words, so they read over any map
    const shade = context.createLinearGradient(0, height - 130, 0, height)
    shade.addColorStop(0, "rgba(5, 7, 13, 0)")
    shade.addColorStop(1, "rgba(5, 7, 13, 0.82)")
    context.fillStyle = shade
    context.fillRect(0, height - 130, width, 130)
    context.textBaseline = "alphabetic"
    context.fillStyle = "#e6eaf2"
    const sans = 'Inter, ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif'
    context.font = `700 22px ${sans}`
    context.fillText("dimOS", 28, height - 28)
    if (title) {
        const mark = context.measureText("dimOS").width
        context.font = `500 22px ${sans}`
        // one line: a title too long for it ends in an ellipsis
        let line = title
        while (line.length > 1 && context.measureText(line).width > width - 28 * 2 - mark - 16) {
            line = line.slice(0, -2).trimEnd() + "…"
        }
        context.fillStyle = "rgba(230, 234, 242, 0.86)"
        context.fillText(line, 28 + mark + 16, height - 28)
    }
}

/**
 * The clip the inspector is showing, as MP4 bytes: all of its seconds from the first, in the view the stage has now
 * (following the robot or not, with the layers that are on). `progress(done, of)` is told as frames are made. The
 * stage is given back as it was.
 */
export async function clipVideo(inspector, clip, progress = () => {}) {
    const trouble = videoTrouble()
    if (trouble) {
        throw new Error(trouble)
    }
    const config = await encoderConfig()
    if (!config) {
        throw new Error("This browser's video encoder doesn't make H.264 at 1280 × 720, so there is no MP4.")
    }
    const { width, height, fps } = VIDEO
    const frames = Math.max(1, Math.round(clip.duration_s * fps))
    const canvas = Object.assign(document.createElement("canvas"), { width, height })
    const context = canvas.getContext("2d", { alpha: false })
    const samples = []
    let description = null
    let colorSpace = null
    let failed = null
    const encoder = new VideoEncoder({
        output(chunk, metadata) {
            const data = new Uint8Array(chunk.byteLength)
            chunk.copyTo(data)
            samples.push({ data, key: chunk.type === "key", time: chunk.timestamp })
            if (metadata?.decoderConfig?.description) {
                const given = metadata.decoderConfig.description
                description = new Uint8Array(given.buffer ?? given, given.byteOffset ?? 0, given.byteLength).slice()
                colorSpace = metadata.decoderConfig.colorSpace ?? null
            }
        },
        error(error) {
            failed = error
        },
    })
    encoder.configure(config)

    const was = { playing: inspector.playing, t: inspector.t }
    const shots = pictures(clip)
    inspector.play(false)
    // from here every frame is drawn here, for its own moment: the inspector neither draws nor resizes in between
    inspector.held = true
    try {
        inspector.resize(width, height, 1)
        for (let i = 0; i < frames && !failed; i++) {
            const t = Math.min(clip.duration_s, i / fps)
            inspector.seek(t)
            // the first frame is where the view has settled, the rest follow it a frame's time apart
            inspector.draw(i ? 1 / fps : 10)
            context.fillStyle = "#070a12"
            context.fillRect(0, 0, width, height)
            context.drawImage(inspector.renderer.domElement, 0, 0, width, height)
            overlay(context, await shots.at(t), clip.title)
            const frame = new VideoFrame(canvas, {
                timestamp: Math.round(i * 1e6 / fps),
                duration: Math.round(1e6 / fps),
            })
            encoder.encode(frame, { keyFrame: i % fps === 0 })
            frame.close()
            progress(i + 1, frames)
            // let the encoder catch up, and the page breathe
            do {
                await sleep(0)
            } while (encoder.encodeQueueSize > 3 && !failed)
        }
        if (!failed) {
            await encoder.flush()
        }
    } finally {
        shots.close()
        if (encoder.state !== "closed") {
            encoder.close()
        }
        inspector.held = false
        inspector.resize()
        inspector.seek(was.t)
        inspector.play(was.playing)
    }
    if (failed) {
        throw new Error(`The browser's video encoder stopped: ${failed.message ?? failed}`)
    }
    if (
        !description || samples.length !== frames ||
        samples.some((sample, i) => i && sample.time <= samples[i - 1].time)
    ) {
        throw new Error("The browser's video encoder gave frames an MP4 can't be made of here, so there is no video.")
    }
    return mp4({ width, height, fps, samples, description, colorSpace })
}
