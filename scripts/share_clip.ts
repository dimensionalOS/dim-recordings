// A clip of a recording as one HTML file, from the command line (what the Replayer's Share dialog saves):
//   deno run -A scripts/share_clip.ts <recording.db|.mcap> [--at <seconds from its start>] [--seconds 10] [--camera]
//       [--title "Our Go2 finds its way through the office"] [--out dimos-clip.html]
// Prints what the file holds, where in the recording it starts (`at`), its size and how long it took. Like the dialog,
// a clip asked for too near the recording's end starts earlier instead, so it is whole, and seconds a clip can't be
// made of get a line that says why. The recording is only read. Needs the built page (`deno task build` in frontend/).
import { buildPreview } from "../backend/recordings/cloud_preview.ts"
import { inspect } from "../backend/recordings/inspect.ts"
import { openSource } from "../backend/replay/source.ts"
import { basename, dirname } from "node:path"
import {
    CLIP_SECONDS,
    clipHtml,
    clipOf,
    clipRobot,
    clipWindow,
    contentsOf,
    NoClip,
    previewOptions,
} from "../backend/share/clip.ts"
import { CLIP_FILE, clipRequest, NOTHING_THERE, PICTURES_OFF, playerPage, spanOf } from "../backend/share/routes.ts"

const flag = (name: string) => {
    const at = Deno.args.indexOf(`--${name}`)
    return at === -1 ? undefined : Deno.args[at + 1]
}
const path = Deno.args[0]
if (!path || path.startsWith("--")) {
    console.error(
        "usage: share_clip.ts <recording.db|.mcap> [--at <seconds from its start>] [--seconds 10] [--camera] [--title <text>] [--out file.html]",
    )
    Deno.exit(2)
}

const started = performance.now()
/** when the recording's first and last message were recorded: `--at` counts from the first */
const source = await openSource(path)
const span = await spanOf(source).finally(() => source.close())
if (!span) {
    console.error("the recording has no messages")
    Deno.exit(1)
}
const request = clipWindow(
    clipRequest(
        span[0] + Number(flag("at") ?? 0),
        flag("seconds") ?? CLIP_SECONDS,
        Deno.args.includes("--camera"),
        flag("title"),
    ),
    ...span,
)
const page = await playerPage()
const preview = request && await buildPreview(path, previewOptions(request))
if (!request || !preview) {
    const why = request && !request.camera ? PICTURES_OFF : NOTHING_THERE
    console.error(`${why} (the recording is ${+(span[1] - span[0]).toFixed(1)} s long)`)
    Deno.exit(1)
}
// which robot it is of, as the app decides it: by the recording's TF frames, then by its name (its file, and the
// folder a memory.db lies in)
const frames = await inspect(path).then(
    (found) => found.tf.edges.flatMap((edge) => [edge.parent, edge.child]),
    () => [],
)
const robot = clipRobot(`${basename(dirname(path))}/${basename(path)}`, frames)
let clip, html
try {
    clip = clipOf(preview, request)
    html = clipHtml(page, clip, robot)
} catch (error) {
    if (!(error instanceof NoClip)) {
        throw error
    }
    console.error(`no clip: ${error.message}`)
    Deno.exit(1)
}
const out = flag("out") ?? CLIP_FILE
await Deno.writeTextFile(out, html)
console.log(JSON.stringify({
    file: out,
    bytes: new TextEncoder().encode(html).length,
    ms: Math.round(performance.now() - started),
    robot: clip.trajectory.length ? robot ?? "pointer" : "none",
    at: Math.round((request.start - span[0]) * 1000) / 1000,
    ...contentsOf(clip),
}))
Deno.exit(0)
