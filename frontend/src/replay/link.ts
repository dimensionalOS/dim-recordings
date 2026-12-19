// Canonical Replayer hash route (`#/replay/<id>` or `#/replay-at/<t>/<id>`), shared by the frontend router and
// backend message endpoint so both produce the exact format `parseRoute` accepts.
export function replayHash(id: string, at?: number): string {
    const route = at === undefined ? "replay" : `replay-at/${at}`
    return `#/${route}/${encodeURIComponent(id)}`
}
