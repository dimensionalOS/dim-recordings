// Hash routes: `#/` the library, `#/transfer` the library with the transfer dialog open (Desktop's "Transfer
// recordings" notification opens this), `#/replay/<id>` the Replayer, `#/replay-at/<t>/<id>` paused at recording time t.
import { Pictures } from "./views/Pictures.tsx"
import { replayHash } from "./replay/link.ts"
import { lazy, Suspense, useEffect, useState } from "react"
import { Button, EmptyState, ErrorBoundary } from "dimos-react"
import { Library } from "./views/Library.tsx"
import { api } from "./api.ts"
import { readExtraDirs } from "./extra_dirs.ts"

// the Replayer (three.js) loads only when a recording is opened in it
const Replay = lazy(() => import("./views/Replay.tsx").then((module) => ({ default: module.Replay })))

export type Route = { view: "pictures" } | { view: "library"; transfer?: boolean } | {
    view: "replay"
    id: string
    at?: number
}

export { replayHash }

export function parseRoute(hash: string): Route {
    if (hash === "#/pictures") return { view: "pictures" }
    if (/^#\/replay-at(?:[/#?]|$)/.test(hash)) {
        const [, , time, encoded = ""] = hash.split("/", 4)
        const at = Number(time)
        try {
            const id = decodeURIComponent(encoded)
            // Accept exactly what we copy. A missing time mustn't become zero or a cut-off escape a different id.
            if (id && Number.isFinite(at) && replayHash(id, at) === hash) return { view: "replay", id, at }
        } catch {
            // malformed percent-encoding
        }
        return { view: "replay", id: "" }
    }
    const match = hash.match(/^#\/replay\/(.+)$/)
    if (match) {
        let id = match[1]
        try {
            id = decodeURIComponent(id)
        } catch {
            // not percent-encoding (a link cut short): the id as written, which the Replayer says it can't open
        }
        return { view: "replay", id }
    }
    return /^#\/transfer\/?$/.test(hash) ? { view: "library", transfer: true } : { view: "library" }
}

export function go(route: Route) {
    location.hash = route.view === "replay"
        ? replayHash(route.id, route.at)
        : route.view === "pictures"
        ? "#/pictures"
        : route.transfer
        ? "#/transfer"
        : "#/"
}

export function App() {
    const [route, setRoute] = useState(parseRoute(location.hash))
    // the backend learns this page's extra folders before the Replayer asks for a recording from one of them
    const [dirsSent, setDirsSent] = useState(false)
    useEffect(() => {
        api.setExtraDirs(readExtraDirs()).catch(() => {}).finally(() => setDirsSent(true))
    }, [])
    useEffect(() => {
        const update = () => setRoute(parseRoute(location.hash))
        addEventListener("hashchange", update)
        return () => removeEventListener("hashchange", update)
    }, [])
    // a view that throws says so, and the next route starts clean (React would otherwise unmount the app)
    return (
        <ErrorBoundary
            key={JSON.stringify(route)}
            fallback={({ error }) => (
                <EmptyState
                    layer
                    icon="warn"
                    tone="warn"
                    title="Something went wrong"
                    message={error instanceof Error ? error.message : String(error)}
                    actions={
                        <Button
                            variant="primary"
                            onClick={() => go({ view: "library" })}
                        >
                            Back to the recordings
                        </Button>
                    }
                />
            )}
        >
            {route.view === "replay"
                ? dirsSent && (
                    <Suspense fallback={null}>
                        <Replay id={route.id} at={route.at} />
                    </Suspense>
                )
                : route.view === "pictures"
                ? dirsSent && <Pictures />
                : <Library transfer={!!route.transfer} />}
        </ErrorBoundary>
    )
}
