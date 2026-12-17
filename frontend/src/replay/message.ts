// The message route takes seconds since the start and looks up the last time <= start + offset.
export function messageOffset(time: number, start: number): number {
    const offset = time - start
    // On small clocks the round trip can land just before the sample (e.g. 0.2 + (0.9 - 0.2)).
    return offset + Math.max(0, time - (start + offset))
}

/** Show a line of text above the fields when the message carries one. */
export function messageText(message: unknown): string | undefined {
    const fields = message && typeof message === "object" ? message as Record<string, unknown> : {}
    for (const value of [message, fields.text, fields.string, fields.data, fields.message]) {
        if (typeof value === "string") {
            const text = value.trim()
            // The replay endpoint replaces long byte arrays with this marker.
            if (text && !/^<\d+ bytes>$/.test(text)) {
                return text
            }
        }
    }
}
