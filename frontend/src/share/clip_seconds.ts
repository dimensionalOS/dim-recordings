// Which seconds of a recording the Share dialog asks for (share_clip.tsx): the lengths it offers and where a clip may
// start. Kept apart from the dialog, with nothing of the page in it, so the app's tests can hold it against what the
// backend does with the same wish (backend/share/clip.ts clipWindow).

/** the clip the dialog opens with */
export const SECONDS = 10
/** up to the longest the file allows (backend/share/clip.ts CLIP_MAX_SECONDS) */
export const LENGTHS = [5, 10, 20]

/**
 * The lengths to offer for a recording `length` seconds long: those shorter than it, and all of it when that is no
 * longer than the longest (7 s: 5 s and all 7; 3 s: all 3). A recording of one moment gets the shortest.
 */
export function lengthsFor(length: number): number[] {
    if (!(length > 0)) {
        return [LENGTHS[0]]
    }
    const shorter = LENGTHS.filter((n) => n < length)
    return length <= LENGTHS[LENGTHS.length - 1] ? [...shorter, length] : shorter
}

/** The one of them the dialog opens with: SECONDS, or all of a shorter recording. */
export function lengthFor(length: number): number {
    const offered = lengthsFor(length)
    return offered.includes(SECONDS) ? SECONDS : offered[offered.length - 1]
}

/** Where a clip of `seconds` starts when it is wanted `at` (both from the recording's start): held inside the recording. */
export function startFor(at: number, length: number, seconds: number): number {
    return Math.min(Math.max(0, at), Math.max(0, length - seconds))
}
