// Replayer → Share clip: some seconds from the playhead as one HTML file that plays offline in any browser
// (backend/share/). The dialog shows the file itself, playing, next to the list of what it holds, counted from the
// file's own bytes; Save hands over those same bytes. Camera pictures and a title are out until they are asked for.
// The same seconds also go out as a video, for a post or a chat: the file in the preview makes it (frontend/share/
// video.js) of what it is showing, and a browser that can't encode one says so.
import { useEffect, useRef, useState } from "react"
import {
    Alert,
    Button,
    Field,
    IconButton,
    Modal,
    Select,
    Slider,
    Spinner,
    Text,
    TextInput,
    Toggle,
    useMobile,
    useTheme,
} from "dimos-react"
import { clock, type Overview } from "../replay/api.ts"
import type { ReplaySource } from "../replay/source.ts"
import { clipIn, contentsOf, megabytes, robotIn, stillIn } from "../../share/contents.js"
import { lengthFor, lengthsFor, startFor } from "./clip_seconds.ts"
import "./share_clip.css"

/** what the saved files are called: nothing of the recording's name or date (backend/share/routes.ts CLIP_FILE) */
const FILE_NAME = "dimos-clip.html"
const VIDEO_NAME = "dimos-clip.mp4"
/** the longest title the file takes (backend/share/clip.ts CLIP_TITLE_MAX) */
const TITLE_MOST = 80
/** how long the preview may stay silent after it was asked for a video before that counts as no answer */
const VIDEO_PATIENCE_MS = 15_000

type ClipFile =
    | { state: "loading" }
    | { state: "error"; message: string }
    | { state: "ready"; html: string; url: string; bytes: number; contents: string[][] }

type Video =
    | { state: "none" }
    /** `done`: the share of its frames made so far */
    | { state: "making"; done: number }
    | { state: "ready"; url: string; bytes: number }
    | { state: "error"; message: string }

/** The file for these seconds, as text: exactly what Save will write. */
async function clipFile(
    id: string,
    start: number,
    seconds: number,
    camera: boolean,
    title: string,
    signal: AbortSignal,
) {
    const query = new URLSearchParams({ start: String(start), seconds: String(seconds), camera: camera ? "1" : "0" })
    if (title) {
        query.set("title", title)
    }
    const response = await fetch(`api/replay/${encodeURIComponent(id)}/clip?${query}`, { signal })
    const text = await response.text()
    if (!response.ok) {
        let message = text
        try {
            message = JSON.parse(text).error ?? text
        } catch {
            // not JSON: the text is the message
        }
        throw new Error(message || `${response.status}`)
    }
    return text
}

/** The button in the Replayer's top bar, and the dialog it opens at the playhead. */
export function ShareClip({ overview, source }: { overview: Overview; source: ReplaySource }) {
    const mobile = useMobile()
    const [at, setAt] = useState<number | null>(null)
    const open = () => {
        source.pause()
        setAt(source.playhead.get().t)
    }
    return (
        <>
            {mobile
                ? <IconButton icon="send" label="Share clip" data-testid="share-clip-button" onClick={open} />
                : (
                    <Button
                        size="sm"
                        icon="send"
                        data-testid="share-clip-button"
                        title="Ten seconds from here as one file anyone can open"
                        onClick={open}
                    >
                        Share clip
                    </Button>
                )}
            {at !== null && <ShareDialog overview={overview} at={at} onClose={() => setAt(null)} />}
        </>
    )
}

function ShareDialog({ overview, at, onClose }: { overview: Overview; at: number; onClose: () => void }) {
    const length = Math.max(0, overview.end - overview.start)
    // ten seconds, or all of a recording that is shorter (clip_seconds.ts)
    const [seconds, setSeconds] = useState(() => lengthFor(length))
    // seconds from the recording's start: the slider's (moving) and the one the file was asked for (let go)
    const latest = Math.max(0, length - seconds)
    const [start, setStart] = useState(() => startFor(at - overview.start, length, seconds))
    const [asked, setAsked] = useState(start)
    const [camera, setCamera] = useState(false)
    const [title, setTitle] = useState("")
    const [file, setFile] = useState<ClipFile>({ state: "loading" })
    const [video, setVideo] = useState<Video>({ state: "none" })
    const frame = useRef<HTMLIFrameElement>(null)
    const look = useTheme().dark ? "dark" : "light"

    useEffect(() => {
        const abort = new AbortController()
        let url = ""
        setFile({ state: "loading" })
        // a video is of the clip it was made from: another clip, no video yet
        setVideo({ state: "none" })
        clipFile(overview.id, overview.start + asked, seconds, camera, title, abort.signal).then(
            (html) => {
                if (abort.signal.aborted) {
                    return
                }
                const clip = clipIn(html)
                if (!clip) {
                    return setFile({ state: "error", message: "The file came back without a clip in it." })
                }
                const blob = new Blob([html], { type: "text/html" })
                url = URL.createObjectURL(blob)
                const contents = contentsOf(clip, robotIn(html), stillIn(html))
                setFile({ state: "ready", html, url, bytes: blob.size, contents })
            },
            (error) => abort.signal.aborted || setFile({ state: "error", message: String(error?.message ?? error) }),
        )
        return () => {
            abort.abort()
            if (url) {
                URL.revokeObjectURL(url)
            }
        }
    }, [overview.id, overview.start, asked, seconds, camera, title])

    // The video: the file in the preview is asked for one and answers with how far it is, then with the MP4's bytes
    // or with why this browser can't make one. Only the preview's own frame is listened to.
    useEffect(() => {
        const heard = (event: MessageEvent) => {
            const said = event.data
            if (event.source !== frame.current?.contentWindow || typeof said?.dimosClip !== "string") {
                return
            }
            if (said.dimosClip === "video-progress") {
                setVideo((now) => now.state === "making" ? { state: "making", done: said.done / said.of } : now)
            } else if (said.dimosClip === "video-error") {
                setVideo({ state: "error", message: String(said.message) })
            } else if (said.dimosClip === "video-done") {
                const blob = new Blob([said.bytes], { type: "video/mp4" })
                const url = URL.createObjectURL(blob)
                setVideo({ state: "ready", url, bytes: blob.size })
                // the press that asked for the video was the wish to save it; the button then saves it again
                Object.assign(document.createElement("a"), { href: url, download: VIDEO_NAME }).click()
            }
        }
        addEventListener("message", heard)
        return () => removeEventListener("message", heard)
    }, [])
    useEffect(() => {
        if (video.state === "ready") {
            return () => URL.revokeObjectURL(video.url)
        }
        if (video.state === "making" && video.done === 0) {
            const waited = setTimeout(
                () => setVideo({ state: "error", message: "The clip in the preview didn't answer." }),
                VIDEO_PATIENCE_MS,
            )
            return () => clearTimeout(waited)
        }
    }, [video])
    const makeVideo = () => {
        setVideo({ state: "making", done: 0 })
        // the preview is a sandboxed frame, a page with no address of its own to name here
        frame.current?.contentWindow?.postMessage({ dimosClip: "video" }, "*")
    }

    return (
        <Modal
            open
            onClose={onClose}
            size="xl"
            className="sc-dialog"
            data-testid="share-clip-dialog"
            title="Share a clip"
            footer={
                <>
                    <Button onClick={onClose}>Close</Button>
                    <Button
                        icon="play"
                        data-testid="share-clip-video"
                        title="The same seconds as an MP4, for a post or a chat"
                        disabled={file.state !== "ready" || video.state === "making"}
                        loading={video.state === "making"}
                        href={video.state === "ready" ? video.url : undefined}
                        download={VIDEO_NAME}
                        onClick={video.state === "ready" ? undefined : makeVideo}
                    >
                        {video.state === "making"
                            ? `Making video… ${Math.round(video.done * 100)}%`
                            : video.state === "ready"
                            ? `Save video · ${megabytes(video.bytes)}`
                            : "Save video"}
                    </Button>
                    <Button
                        variant="primary"
                        icon="download"
                        data-testid="share-clip-save"
                        disabled={file.state !== "ready"}
                        href={file.state === "ready" ? file.url : undefined}
                        download={FILE_NAME}
                    >
                        {file.state === "ready" ? `Save file · ${megabytes(file.bytes)}` : "Save file"}
                    </Button>
                </>
            }
        >
            <div className="sc-body">
                <div className="sc-preview">
                    {file.state === "ready" && (
                        // the file itself, from the text Save writes; sandboxed, so it runs as a page of its own.
                        // It is the frame's srcdoc and not a blob: address: Desktop lets an app's page frame any
                        // web page (frame-src *), and that * doesn't cover blob:. On its own the file is light or
                        // dark with the system of whoever opens it; in here it is told the app's look, which the
                        // system's setting needn't match, by the frame's name (player.html reads it, once: another
                        // look is another frame)
                        <iframe
                            ref={frame}
                            key={look}
                            name={`dimos-clip-${look}`}
                            className="sc-frame"
                            data-testid="share-clip-frame"
                            title="The file as it opens"
                            sandbox="allow-scripts"
                            srcDoc={file.html}
                        />
                    )}
                    {file.state === "loading" && (
                        <div className="sc-wait">
                            <Spinner />
                            <Text muted>Cutting the clip…</Text>
                        </div>
                    )}
                    {file.state === "error" && (
                        <Alert tone="warn" title="No clip from these seconds" className="sc-error">
                            {file.message}
                        </Alert>
                    )}
                </div>
                <div className="sc-side">
                    <Text muted small>
                        One HTML file: it opens in any browser, on a laptop or a phone, with no network. What plays here
                        is the file itself.
                    </Text>
                    <Field label="Title" hint="Optional. In the file only if you type one.">
                        <TextInput
                            data-testid="share-clip-title"
                            value={title}
                            maxLength={TITLE_MOST}
                            placeholder="Our Go2 finds its way through the office"
                            onCommit={(text) => setTitle(text.trim())}
                        />
                    </Field>
                    <Field label={`Starts at ${clock(start)}`}>
                        <Slider
                            data-testid="share-clip-start"
                            aria-label="Where the clip starts"
                            value={start}
                            min={0}
                            max={latest}
                            step={0.1}
                            showValue={false}
                            disabled={latest <= 0}
                            onChange={setStart}
                            onCommit={setAsked}
                        />
                    </Field>
                    <Field label="Length" inline>
                        <Select
                            size="sm"
                            data-testid="share-clip-seconds"
                            value={seconds}
                            options={lengthsFor(length).map((n) => ({
                                value: n,
                                label: n < length ? `${n} s` : `${+n.toFixed(1)} s · whole recording`,
                            }))}
                            onChange={(n: number) => {
                                const from = startFor(start, length, n)
                                setSeconds(n)
                                setStart(from)
                                setAsked(from)
                            }}
                        />
                    </Field>
                    <div className="sc-camera">
                        <Toggle
                            data-testid="share-clip-camera"
                            value={camera}
                            onChange={setCamera}
                            label="Camera pictures"
                        />
                        <Text muted small>Off until you turn them on: they can show people and homes.</Text>
                    </div>
                    {video.state === "error" && (
                        <Alert tone="warn" title="No video" data-testid="share-clip-video-error">
                            {video.message} Nothing was saved.
                        </Alert>
                    )}
                    <div className="sc-contents" data-testid="share-clip-contents">
                        <Text className="sc-heading">In this file</Text>
                        {file.state === "ready"
                            ? (
                                <dl>
                                    {[...file.contents, ["File", `${megabytes(file.bytes)}, ${FILE_NAME}`]].map((
                                        [what, value],
                                    ) => (
                                        <div key={what}>
                                            <dt>{what}</dt>
                                            <dd>{value}</dd>
                                        </div>
                                    ))}
                                </dl>
                            )
                            : <Text muted small>{file.state === "loading" ? "Counting…" : "Nothing yet."}</Text>}
                        <Text muted small>
                            Nothing else goes in: no file names, no dates, no other sensors. The lidar shows what was
                            within 20 m of the robot, and that can include things it saw before these seconds.
                        </Text>
                    </div>
                </div>
            </div>
        </Modal>
    )
}
