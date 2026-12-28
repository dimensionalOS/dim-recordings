// The page a shared clip opens with: the cloud console's recording inspector (inspector.js: the file web keeps at
// apps/console/static/inspector.js, unchanged) around the clip this file carries in its #clip-data script. The
// inspector draws the map, the robot, the path, the camera and the timeline; this adds what only a page on its own
// needs: the list of what the file holds, playing again at the end, keys, a bigger camera on a click, and the clip
// as a video for the page that shows this file in a frame and asks for one (the Replayer's Share dialog).
import "./inspector.js"
import { contentsOf, lidarNote } from "./contents.js"
import { clipVideo, PICTURE_LASTS } from "./video.js"

const $ = (selector) => document.querySelector(selector)
const stage = $(".point-stage")
const empty = $("#viewer-empty")

// The inspector shows a console preview's timelapse in a <video> beside the camera picture. A clip has none, but the
// inspector looks for the element. It is made here and not written in the page, because where scripts don't run a
// browser draws controls of its own for every <video>.
const video = Object.assign(document.createElement("video"), {
    id: "inspector-video",
    className: "inspector-camera",
    muted: true,
    playsInline: true,
    hidden: true,
})
$("#inspector-camera").after(video)

function fail(message) {
    empty.hidden = false
    empty.textContent = message
}

// Where the inspector can't show the clip (a browser with WebGL off: it says why), the page is what it is where no
// script runs: the picture of the clip (player.css, html[data-still]), with that reason as the one line under it. A
// clip of a camera alone has no picture (backend/share/clip.ts), and the line says that too.
document.addEventListener("dimos:inspect-failed", (event) => {
    document.documentElement.dataset.still = ""
    const why = event.detail?.message || "This browser can't play the clip."
    const instead = $("#clip-still-picture").hidden
        ? "And there is no picture of this clip: it has no map and no path, only the camera."
        : "So this is a picture of the clip."
    $("#clip-still-line").textContent = `${why} ${instead}`
})

/** what a JSON script of the page holds, or null */
function carried(id) {
    try {
        return JSON.parse($(id).textContent)
    } catch {
        return null
    }
}
const clip = carried("#clip-data")
// the model of the clip's robot: in the file only when the clip is of that robot
const robot = carried("#clip-robot")
// the inspector, once it has the clip (it says so itself)
let inspector = null
document.addEventListener("dimos:inspected", (event) => (inspector = event.detail))
if (!clip) {
    fail("This page is the player on its own: there is no clip in it.")
} else {
    // the sender's title when they gave one (the file already has it as its <title>), else what the file is
    const title = clip.title || `Robot clip · ${+clip.duration_s.toFixed(1)} s`
    document.title = `${title} · dimOS`
    $(".clip-title").textContent = title
    // the sender's own line is shown whole, in a narrow window too (player.css)
    $(".clip-title").classList.toggle("clip-title--typed", Boolean(clip.title))
    $("#clip-contents").replaceChildren(
        ...contentsOf(clip, robot, $("#clip-still-picture").src).map(([what, value]) => {
            const row = document.createElement("li")
            for (const text of [what, value]) {
                const cell = document.createElement("span")
                cell.textContent = text
                row.append(cell)
            }
            return row
        }),
    )
    empty.hidden = true
    // lidar the clip had to leave out is said on the stage, where the map would be
    const note = lidarNote(clip)
    $("#clip-note").textContent = note && `Lidar ${note}.`
    $("#clip-note").hidden = !note
    document.dispatchEvent(new CustomEvent("dimos:inspect", { detail: { id: "clip", preview: { doc: clip, robot } } }))
}

// A camera picture from over a second ago says nothing about this moment, so it goes (player.css; video.js leaves it
// out of a video's frames by the same rule). The inspector itself keeps a picture up until the next one comes, which
// the few thumbnails of a console preview need; it says on the stage which picture and which moment it is showing.
new MutationObserver(() => {
    const { t, camera } = stage.dataset
    stage.classList.toggle("camera-gone", Boolean(camera) && Number(t) - Number(camera) > PICTURE_LASTS)
}).observe(stage, { attributes: true, attributeFilter: ["data-t", "data-camera"] })

const about = $("#clip-about")
const aboutButton = $("#clip-about-open")
aboutButton.addEventListener("click", () => {
    about.hidden = !about.hidden
    aboutButton.setAttribute("aria-expanded", String(!about.hidden))
})

// A clip is short: at its end it starts again, unless whoever is watching stopped it there or dragged to the end.
// (The inspector stops itself at the end and names its button Play; a press or a drag just before is the watcher's.)
const playButton = $("#recording-play")
let touched = -Infinity
const touch = () => (touched = performance.now())
playButton.addEventListener("click", touch, true)
for (const type of ["input", "pointerdown"]) {
    $("#recording-time").addEventListener(type, touch, true)
}
new MutationObserver(() => {
    const ended = clip && playButton.textContent === "Play" && Number(stage.dataset.t) >= clip.duration_s - 0.05
    if (ended && !making && performance.now() - touched > 250) {
        playButton.click()
    }
}).observe(playButton, { childList: true })

// The page that shows this file in a frame can ask for the clip as a video ({ dimosClip: "video" }). It is made here,
// where the clip and its player are, and handed back as MP4 bytes, with how far it is on the way; a browser that
// can't make one answers with why. The file opened on its own has nobody to ask it.
let making = false
const busy = $("#clip-making")
addEventListener("message", async (event) => {
    if (event.source !== parent || parent === window || event.data?.dimosClip !== "video" || making) {
        return
    }
    const answer = (message, transfer = []) =>
        parent.postMessage(message, event.origin === "null" ? "*" : event.origin, transfer)
    making = true
    busy.hidden = false
    try {
        if (!clip || !inspector) {
            throw new Error("There is no clip playing to make a video of.")
        }
        const bytes = await clipVideo(inspector, clip, (done, of) => {
            busy.textContent = `Making the video… ${Math.round((done / of) * 100)}%`
            answer({ dimosClip: "video-progress", done, of })
        })
        answer({ dimosClip: "video-done", bytes: bytes.buffer }, [bytes.buffer])
    } catch (error) {
        answer({ dimosClip: "video-error", message: String(error?.message ?? error) })
    } finally {
        making = false
        busy.hidden = true
        busy.textContent = "Making the video…"
    }
})

// the camera is small so the map shows; a click makes it the main thing and back
$("#inspector-camera").addEventListener("click", () => stage.classList.toggle("camera-large"))

// space plays and pauses, the arrows step a tenth of a second (the slider does its own when it has the focus)
addEventListener("keydown", (event) => {
    if (making || event.target.closest?.("button, input, a") || event.metaKey || event.ctrlKey || event.altKey) {
        return
    }
    const slider = $("#recording-time")
    touch()
    if (event.key === " ") {
        event.preventDefault()
        $("#recording-play").click()
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault()
        slider.value = String(Number(stage.dataset.t ?? 0) + (event.key === "ArrowLeft" ? -0.1 : 0.1))
        slider.dispatchEvent(new Event("input", { bubbles: true }))
    } else if (event.key === "Escape" && !about.hidden) {
        aboutButton.click()
    }
})
