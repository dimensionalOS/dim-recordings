// An MP4 file around H.264 frames a browser encoded (video.js): one video track, the index before the frames so a
// player can start at once, every time field zero (the file says nothing of when it was made), and no other box:
// no name, no tool, no comment.

const text = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0))
const u8 = (...values) => Uint8Array.from(values)
const u16 = (...values) => new Uint8Array(values.flatMap((v) => [(v >>> 8) & 255, v & 255]))
const u32 = (...values) =>
    new Uint8Array(values.flatMap((v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]))

function joined(parts) {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
    let at = 0
    for (const part of parts) {
        out.set(part, at)
        at += part.length
    }
    return out
}

/** A box: its size, its four letters, what is in it. */
const box = (type, ...parts) => {
    const body = joined(parts)
    return joined([u32(body.length + 8), text(type), body])
}
/** A box that starts with a version and flags. */
const full = (type, version, flags, ...parts) => box(type, u32((version << 24) | flags), ...parts)

/** the unit matrix every player expects in a movie and a track header */
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)
/** what `colr` calls the colours WebCodecs names (ISO/IEC 23091-2) */
const PRIMARIES = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 }
const TRANSFER = { bt709: 1, smpte170m: 6, "iec61966-2-1": 13, linear: 8, pq: 16, hlg: 18 }
const MATRICES = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, "bt2020-ncl": 9 }

/**
 * The file. `samples` are the encoder's frames in order, each `{ data: Uint8Array, key: boolean }` and `1 / fps`
 * seconds long; `description` is the encoder's AVCDecoderConfigurationRecord (its decoderConfig.description);
 * `colorSpace` its decoderConfig.colorSpace, when it gave one.
 */
export function mp4({ width, height, fps, samples, description, colorSpace }) {
    const scale = fps * 1000
    const delta = 1000
    const duration = samples.length * delta
    const sizes = samples.map((sample) => sample.data.length)
    const keys = samples.flatMap((sample, i) => (sample.key ? [i + 1] : []))
    const colors = colorSpace && PRIMARIES[colorSpace.primaries] && TRANSFER[colorSpace.transfer] &&
            colorSpace.matrix in MATRICES
        ? box(
            "colr",
            text("nclx"),
            u16(PRIMARIES[colorSpace.primaries], TRANSFER[colorSpace.transfer], MATRICES[colorSpace.matrix]),
            u8(colorSpace.fullRange ? 0x80 : 0),
        )
        : new Uint8Array(0)
    const entry = box(
        "avc1",
        u8(0, 0, 0, 0, 0, 0),
        u16(1), // the one data reference
        new Uint8Array(16),
        u16(width, height),
        u32(0x480000, 0x480000, 0), // 72 dpi
        u16(1), // a frame a sample
        new Uint8Array(32), // no encoder's name
        u16(24, 0xffff),
        box("avcC", description),
        colors,
    )
    const ftyp = box("ftyp", text("isom"), u32(0x200), text("isomiso2avc1mp41"))
    // each frame is a chunk of its own, so the index says where every one of them starts
    const moov = (first) => {
        let at = first
        const offsets = sizes.map((size) => {
            const offset = at
            at += size
            return offset
        })
        return box(
            "moov",
            full(
                "mvhd",
                0,
                0,
                u32(0, 0, scale, duration, 0x10000),
                u16(0x100, 0),
                u32(0, 0),
                MATRIX,
                new Uint8Array(24),
                u32(2),
            ),
            box(
                "trak",
                full(
                    "tkhd",
                    0,
                    3,
                    u32(0, 0, 1, 0, duration, 0, 0),
                    u16(0, 0, 0, 0),
                    MATRIX,
                    u32(width << 16, height << 16),
                ),
                box(
                    "mdia",
                    full("mdhd", 0, 0, u32(0, 0, scale, duration), u16(0x55c4, 0)), // language: undetermined
                    full("hdlr", 0, 0, u32(0), text("vide"), u32(0, 0, 0), text("Video\0")),
                    box(
                        "minf",
                        full("vmhd", 0, 1, u16(0, 0, 0, 0)),
                        box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))),
                        box(
                            "stbl",
                            full("stsd", 0, 0, u32(1), entry),
                            full("stts", 0, 0, u32(1, samples.length, delta)),
                            full("stss", 0, 0, u32(keys.length, ...keys)),
                            full("stsc", 0, 0, u32(1, 1, 1, 1)),
                            full("stsz", 0, 0, u32(0, sizes.length, ...sizes)),
                            full("stco", 0, 0, u32(offsets.length, ...offsets)),
                        ),
                    ),
                ),
            ),
        )
    }
    // the index's own length doesn't depend on where the frames start, so it is laid out once to learn that
    const first = ftyp.length + moov(0).length + 8
    const data = sizes.reduce((sum, size) => sum + size, 0)
    return joined([ftyp, moov(first), u32(data + 8), text("mdat"), ...samples.map((sample) => sample.data)])
}
