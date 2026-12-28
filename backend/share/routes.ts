// Share a clip: some seconds of a recording as one HTML file that plays offline (clip.ts). The Replayer's Share
// dialog asks for the file, shows it and lists what is in it before it is saved; this is the one endpoint behind it.
import { join } from "node:path"
import { HttpError, type Route } from "../http.ts"
import { inChild } from "../recordings/child_jobs.ts"
import { NotFound } from "../recordings/library.ts"
import type { Services } from "../recordings/routes.ts"
import { acquire } from "../replay/player.ts"
import type { Source } from "../replay/source.ts"
import {
    CLIP_MAX_SECONDS,
    CLIP_SECONDS,
    CLIP_TITLE_MAX,
    clipHtml,
    clipOf,
    type ClipRequest,
    clipRobot,
    clipTitle,
    clipWindow,
    NoClip,
    previewOptions,
} from "./clip.ts"

/** what the saved file is called: no recording name or date in it */
export const CLIP_FILE = "dimos-clip.html"

/** where the app's built page is: main.ts's --frontend, else this checkout's frontend/dist */
function frontendDir(): string {
    const at = Deno.args.indexOf("--frontend")
    return at === -1 ? new URL("../../frontend/dist", import.meta.url).pathname : Deno.args[at + 1]
}

/** The clip player page (frontend/share/, which the frontend build writes to dist/share/player.html). */
export async function playerPage(dir = frontendDir()): Promise<string> {
    try {
        return await Deno.readTextFile(join(dir, "share", "player.html"))
    } catch {
        throw new HttpError(503, "the clip player isn't built yet: run `deno task build` in frontend/")
    }
}

/** A request's start, seconds, camera and title as a clip request; a 400 says what was wrong. */
export function clipRequest(start: unknown, seconds: unknown, camera: unknown, title?: unknown): ClipRequest {
    const from = Number(start)
    const length = seconds === undefined || seconds === "" ? CLIP_SECONDS : Number(seconds)
    if (start === "" || !Number.isFinite(from)) {
        throw new HttpError(400, "start is the clip's first second on the recording's clock (a Replayer playhead's t)")
    }
    if (!Number.isFinite(length) || length <= 0 || length > CLIP_MAX_SECONDS) {
        throw new HttpError(400, `seconds is how long the clip is: more than 0, at most ${CLIP_MAX_SECONDS}`)
    }
    const named = clipTitle(title)
    return {
        start: from,
        seconds: length,
        camera: camera === true || camera === "1" || camera === "true",
        ...(named ? { title: named } : {}),
    }
}

/** When a recording's first and its last message were recorded (the Replayer's start and end); null for an empty one. */
export async function spanOf(source: Source): Promise<[number, number] | null> {
    let first = Infinity, last = -Infinity
    for (const stream of source.streams) {
        const { times } = await source.index(stream.name)
        if (times.length) {
            first = Math.min(first, times[0])
            last = Math.max(last, times[times.length - 1])
        }
    }
    return first <= last ? [first, last] : null
}

/** what a clip of seconds without a message in them gets instead */
export const NOTHING_THERE = "nothing was recorded in those seconds: no lidar, camera or poses"

/** and seconds that hold nothing a clip shows while the camera's pictures are off: a camera may have recorded them */
export const PICTURES_OFF = "no lidar or poses were recorded in those seconds, and camera pictures are off"

export function shareRoutes({ library }: Services, page: () => Promise<string> = playerPage): Route[] {
    return [{
        method: "GET",
        path: "api/replay/{id}/clip",
        description:
            "Some seconds of a recording as one HTML file that plays offline in any browser, to send to someone who " +
            "has nothing installed: the lidar map of those seconds coloured by height, each scan, the robot on its " +
            "path (a Unitree Go2 as a model of one, any other robot as a pointer) and a timeline, in the cloud " +
            "console's recording inspector. It plays by itself and the view follows the robot. camera=1 adds the " +
            "camera's pictures from those seconds; they are left out unless asked for, because they can show people " +
            "and homes. title puts a line of the sender's own at its top. The file stays under 15 MB: seconds that " +
            "hold more lose every second picture until they fit, then scans the same way. Nothing else of the " +
            "recording is in the file: no name, path or date, no message from outside those seconds, and not where " +
            "on its map the robot was: places count from its first pose in the clip, and seconds that hold a place " +
            "further off than a robot gets (poses that jump) get a 409 that says so instead of a file. The lidar " +
            "shows what was within 20 m of the robot, and that can include things it saw before these seconds. A " +
            "clip that would run past the recording's end starts earlier instead, and one longer than the " +
            "recording is all of it. Where scripts don't run (an iPhone's preview of an attachment) it shows a " +
            "picture of the map and how to open it",
        params: {
            id: {
                type: "string",
                required: true,
                description:
                    "recording id: its path inside the recordings folder (.extra/<hash>/<path> for an extra folder's)",
            },
            start: {
                type: "number",
                required: true,
                description: "the clip's first second, on the recording's clock (a Replayer playhead's t)",
            },
            seconds: {
                type: "number",
                description: `how long it is (default ${CLIP_SECONDS}, at most ${CLIP_MAX_SECONDS})`,
            },
            camera: { type: "string", description: "1: with the camera's pictures (default: without)" },
            title: {
                type: "string",
                description:
                    `a title for the clip, shown at its top and as the page's title (one line, at most ${CLIP_TITLE_MAX} ` +
                    "characters; default: none, and then the file holds none)",
            },
        },
        handler: async ({ id, start, seconds, camera, title }) => {
            const asked = clipRequest(start, seconds, camera, title)
            let recording
            try {
                recording = await library.get(String(id))
            } catch (error) {
                throw error instanceof NotFound ? new HttpError(404, error.message) : error
            }
            if (recording.format === "rrd") {
                throw new HttpError(400, "an .rrd has no clip: share the recording it was made from")
            }
            const html = await page()
            // where the recording begins and ends, as the Replayer has it: the clip is cut from inside that
            const opened = await acquire(recording.path)
            let span
            try {
                span = await spanOf(opened.source)
            } finally {
                opened.release()
            }
            const request = span && clipWindow(asked, ...span)
            if (!request) {
                throw new HttpError(404, NOTHING_THERE)
            }
            // read in a child process, like every heavy read of a recording (someone is waiting: the user lane)
            const preview = await inChild("cloudPreview", [recording.path, previewOptions(request)], {
                lane: "user",
                path: recording.path,
            })
            if (!preview) {
                throw new HttpError(404, request.camera ? NOTHING_THERE : PICTURES_OFF)
            }
            // which robot it is of: the recording's TF frames (when it has been read), then its name
            const frames = recording.inspection?.tf.edges.flatMap((edge) => [edge.parent, edge.child]) ?? []
            let file
            try {
                file = clipHtml(html, clipOf(preview, request), clipRobot(String(id), frames))
            } catch (error) {
                throw error instanceof NoClip ? new HttpError(409, error.message) : error
            }
            return new Response(file, {
                headers: {
                    "content-type": "text/html; charset=utf-8",
                    "content-disposition": `attachment; filename="${CLIP_FILE}"`,
                    "cache-control": "no-store",
                },
            })
        },
    }]
}
