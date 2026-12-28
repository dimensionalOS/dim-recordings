// What a clip holds, as the lines shown to whoever is about to save it (the Replayer's Share dialog) and to whoever
// opens it (the page's "In this file"). Both count the clip that is in the file, so neither can disagree with it.
const DATA = /<script type="application\/json" id="clip-data">([\s\S]*?)<\/script>/
const ROBOT = /<script type="application\/json" id="clip-robot">([\s\S]*?)<\/script>/
const STILL = /<img id="clip-still-picture" src="([^"]*)"/

function carried(place, html) {
    try {
        return JSON.parse(place.exec(html)?.[1] ?? "null")
    } catch {
        return null
    }
}

/** The clip inside a saved file's text (what the page itself reads), or null when there is none. */
export const clipIn = (html) => carried(DATA, html)
/** The model of the clip's robot inside a saved file's text, or null: the clip then draws a pointer. */
export const robotIn = (html) => carried(ROBOT, html)
/** The picture a saved file shows where its scripts don't run, as the data: address it is kept as ("" for none). */
export const stillIn = (html) => STILL.exec(html)?.[1] ?? ""

const count = (n) => n.toLocaleString("en-US")
/** points in a packed cloud: base64 of int16 x, y, z */
const points = (packed) => Math.floor((packed.length * 3) / 4 / 6)
/** bytes behind a base64 text */
const size = (base64) => Math.floor((base64.length * 3) / 4)

/** Bytes as a person reads them: 870 kB, 3.2 MB. */
export function megabytes(bytes) {
    return bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} kB` : `${(bytes / 1e6).toFixed(1)} MB`
}

/**
 * What a clip says of lidar it had to leave out, or "": the recording has some in those seconds, but none of it lay
 * within reach of the robot (it is in another frame than the poses, say).
 */
export const lidarNote = (clip) => clip.lidar_off_path ? "left out, it doesn't fit the robot's path" : ""

/** Everything in a clip's file, as [what, how much] lines: the clip, the model of its robot and its still picture. */
export function contentsOf(clip, robot = null, still = "") {
    const scanPoints = clip.scans.reduce((sum, scan) => sum + points(scan.points), 0)
    const pictures = clip.camera.reduce((sum, shot) => sum + size(shot.jpeg), 0)
    // without poses no robot is drawn, as a model or as a pointer
    const noModel = clip.trajectory.length ? "none, a pointer instead" : "none"
    // with no map to draw (its lidar was left out, or there was none), the still is of the path alone
    const above = `the ${clip.map ? "map" : "path"} from above`
    return [
        ...(clip.title ? [["Title", clip.title]] : []),
        ["Length", `${+clip.duration_s.toFixed(1)} s`],
        ["Lidar map", clip.map ? `${count(points(clip.map))} points` : lidarNote(clip) || "none"],
        ["Lidar scans", clip.scans.length ? `${count(clip.scans.length)} · ${count(scanPoints)} points` : "none"],
        ["Robot path", clip.trajectory.length ? `${count(clip.trajectory.length)} poses` : "none"],
        [
            "Camera pictures",
            clip.camera.length ? `${count(clip.camera.length)} · ${megabytes(pictures)}` : "not included",
        ],
        ["Robot model", robot?.parts?.length ? `${robot.name}, with its licence` : noModel],
        ...(still ? [["Still picture", `${above} · ${megabytes(size(still.replace(/^[^,]*,/, "")))}`]] : []),
    ]
}
