import { type KeyboardEvent, useEffect, useRef, useState } from "react"
import { Button, Icon, Progress, SearchInput } from "dimos-react"
import { api, bytes, duration, type Indexing, type Page, type Picture, type Plan } from "../api.ts"
import { clock } from "../replay/api.ts"
import { replayHash } from "../replay/link.ts"
import "./pictures.css"

const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" })
// Keep the question out of URLs and restore keyboard focus after a trip to Replay.
let previous = { question: "", focus: "", byTime: false }

export function PictureForm({ submit }: { submit?: (value: string) => void }) {
    const [value, edit] = useState(submit ? previous.question : "")
    return (
        <form
            className="pic-form"
            onSubmit={(e) => {
                e.preventDefault()
                if (!value.trim()) return
                previous = { question: value.trim(), focus: "", byTime: false }
                if (submit) submit(previous.question)
                else location.hash = "#/pictures"
            }}
        >
            <SearchInput
                value={value}
                onChange={edit}
                placeholder="Search camera pictures…"
                aria-label="Search pictures"
                maxLength={240}
            />
            <Button icon={submit ? undefined : "camera"} type="submit" variant="primary" disabled={!value.trim()}>
                {submit ? "Search" : "Pictures"}
            </Button>
        </form>
    )
}

function tile({ id, stream, ts, offset, others }: Picture) {
    const when = date.format(ts * 1000)
    const time = clock(offset)
    const count = others ? "Also in " + others + " other recording" + (others === 1 ? "" : "s") : ""
    const href = replayHash(id, ts)
    const src = "api/replay/" + encodeURIComponent(id) + "/frame?stream=" + encodeURIComponent(stream) + "&t=" + offset
    return (
        <a
            key={href}
            href={href}
            title={id + " · " + stream + " · " + when + " · " + time}
            aria-label={"Open Replay on " + when + " at " + time + " in " + id + ". " + count}
            onClick={() => previous.focus = href}
        >
            <img src={src} alt={"Camera at " + time} />
            <span className="pic-time">
                <Icon name="play" size={12} />
                {time}
            </span>
            {count && <span className="pic-count">{count}</span>}
            <span className="pic-date">{when}</span>
        </a>
    )
}

function navigate(e: KeyboardEvent<HTMLDivElement>) {
    const grid = e.currentTarget
    const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length
    const delta: Record<string, number> = { ArrowUp: -columns, ArrowDown: columns, ArrowLeft: -1, ArrowRight: 1 }
    if (delta[e.key] && !e.altKey && !e.metaKey) {
        e.preventDefault()
        const anchors = Array.from(grid.querySelectorAll("a"))
        anchors[anchors.indexOf(e.target as HTMLAnchorElement) + delta[e.key]]?.focus()
    }
}

export function Pictures() {
    const [result, show] = useState<Page | Plan>()
    const [job, update] = useState<Indexing>()
    const [busy, setBusy] = useState(false)
    const [error, warn] = useState("")
    const [byTime, sort] = useState(previous.byTime)
    const grid = useRef<HTMLDivElement>(null)
    const request = useRef(0)
    const focus = useRef("")
    const page = result && "hits" in result ? result : undefined
    const plan = result && "ticket" in result ? result : undefined
    const hits = page?.hits ?? []
    const addition = page?.addition

    async function search(question: string, ticket?: string, more = false) {
        const id = ++request.current
        setBusy(true)
        warn("")
        if (!more && !ticket) show(undefined)
        try {
            // A reload loses the private question, but the app still owns any job.
            let answer = question
                ? await api.pictures(question, more ? hits.length : 0, ticket)
                : await api.indexing("status")
            while ("running" in answer) {
                if (id !== request.current) return
                if (answer.failed) throw new Error(answer.failed)
                if (!answer.running) {
                    update(undefined)
                    if (!question) return
                    answer = await api.pictures(question, 0)
                    continue
                }
                update(answer)
                await new Promise((resolve) => setTimeout(resolve, 300))
                if (id !== request.current) return
                answer = await api.indexing("status")
            }
            if (id !== request.current) return
            if ("hits" in answer) {
                const next = answer.hits[0]
                if (more) answer.hits = hits.concat(answer.hits)
                focus.current = more && next ? replayHash(next.id, next.ts) : previous.focus
            }
            show(answer)
        } catch (e) {
            if (id === request.current) warn(e instanceof Error ? e.message : String(e))
        } finally {
            if (id === request.current) {
                setBusy(false)
                update(undefined)
            }
        }
    }
    useEffect(() => {
        search(previous.question)
        return () => {
            request.current++
        }
    }, [])
    useEffect(() => {
        if (page && focus.current) {
            const link = Array.from(grid.current?.querySelectorAll("a") ?? []).find((a) => a.hash === focus.current)
            link?.focus()
        }
    }, [page])
    const order = (value: boolean, label: string) => (
        <Button
            size="sm"
            variant={value === byTime ? "default" : "ghost"}
            pressed={value === byTime}
            onClick={() => {
                previous.byTime = value
                sort(value)
            }}
        >
            {label}
        </Button>
    )
    const stop = (
        <Button disabled={job?.stopping} onClick={() => api.indexing("stop").catch((e) => warn(e.message))}>
            Stop
        </Button>
    )
    const views = byTime ? [...hits].sort((a, b) => b.ts - a.ts) : hits
    return (
        <main className="pic-search">
            <header>
                <Button href="#/" size="sm" icon="arrow-left" variant="ghost">Recordings</Button>
                <h1>
                    <Icon name="camera" size={19} />Picture search
                </h1>
                {result && <span>{result.recordings} recording{result.recordings === 1 ? "" : "s"}</span>}
            </header>
            <PictureForm
                submit={(q) => {
                    sort(false)
                    search(q)
                }}
            />
            {result && result.skipped.length > 0 && (
                <details className="dr-disclosure pic-skipped">
                    <summary className="dr-disclosure__summary">
                        {result.skipped.length} {result.skipped.length === 1 ? "camera" : "cameras"} skipped
                    </summary>
                    <ul>{result.skipped.map((message) => <li key={message}>{message}</li>)}</ul>
                </details>
            )}
            {error && <p role="alert">{error}</p>}
            {addition && !job && (
                <div className="rec-row-flex">
                    {addition.pending === 1
                        ? "1 new recording isn't searched yet"
                        : addition.pending + " new recordings aren't searched yet"}
                    <Button size="sm" disabled={busy} onClick={() => search(previous.question, addition.ticket)}>
                        Index now
                    </Button>
                </div>
            )}
            {job
                ? (
                    <article>
                        <h2>{job.stopping ? "Stopping after this batch…" : "Indexing camera pictures"}</h2>
                        <Progress value={job.done / job.total} label="Frames indexed" />
                        <p role="status">
                            {job.done.toLocaleString()} of {job.total.toLocaleString()} frames {job.downloading
                                ? "· Downloading CLIP…"
                                : job.remaining === null
                                ? "· Timing the first batches…"
                                : "· about " + duration(job.remaining) + " left"}
                        </p>
                        {stop}
                    </article>
                )
                : busy && plan?.download
                ? (
                    <article>
                        <h2>Downloading CLIP…</h2>
                        {stop}
                    </article>
                )
                : plan
                ? (
                    <article>
                        <h2>{plan.done ? "Resume indexing" : plan.pending ? "Index camera pictures" : "Load CLIP"}</h2>
                        {plan.pending > 0 && (
                            <p>
                                {plan.pending} recording{plan.pending === 1 ? "" : "s"} · {plan.total.toLocaleString()}
                                {" "}
                                samples at up to 2 per second per camera · roughly {bytes(plan.total * 5000)}{" "}
                                for the index. Time remaining appears after the first two batches.
                            </p>
                        )}
                        <p>
                            {plan.download
                                ? "Downloads CLIP ViT-B/32 from Hugging Face (up to 1.2 GB)."
                                : "CLIP is already on this computer. No download needed."}{" "}
                            Pictures and searches stay here.
                        </p>
                        {plan.done > 0 && <p>{plan.done.toLocaleString()} frames saved.</p>}
                        <Button
                            variant="primary"
                            disabled={busy}
                            onClick={() => search(previous.question, plan.ticket)}
                        >
                            {plan.done ? "Resume" : plan.pending ? "Start indexing" : "Download and search"}
                        </Button>
                    </article>
                )
                : busy
                ? <p role="status">Searching recordings…</p>
                : null}
            {page && (
                <section>
                    <span role="status">
                        {hits.length > 24
                            ? hits.length + " moments shown. Even the closest match can be wrong."
                            : hits.length === 24
                            ? "The 24 moments that look most like your words. You always get 24, even if the robot never saw it."
                            : hits.length
                            ? "These are all the distinct views. Even the closest match can be wrong."
                            : "No camera pictures available in these recordings."}
                    </span>
                    {hits.length > 1 && (
                        <div role="group" aria-label="Order these pictures" title="Sort the moments on this page">
                            {order(false, "Best match")}
                            {order(true, "By time")}
                        </div>
                    )}
                </section>
            )}
            <div className="pic-grid" ref={grid} onKeyDown={navigate} aria-busy={busy}>{views.map(tile)}</div>
            {page?.more && (
                <footer>
                    <Button disabled={busy} onClick={() => search(page.text!, undefined, true)}>Show more</Button>
                </footer>
            )}
        </main>
    )
}
