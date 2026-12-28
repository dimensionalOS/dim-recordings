// Share clip (backend/share/): what goes into the one file. The parts that would be embarrassing if they were wrong:
// a message from outside the chosen seconds, where on its map the robot was (a cloud or a pose in another frame, the
// far end of a map a mapper collected, poses that jump, far or near), lidar that is there and called missing, or left
// out without a word, a file with nothing in it, camera pictures or a title nobody asked for, pictures the Replayer
// shows and a clip can't read, a camera's own metadata left in a picture, a name or a date riding along, a Go2's
// model in a clip of another robot, a still picture that isn't one, a video that shows a camera picture before it was
// taken or long after, a page that shows a robot, a scan or a picture from later, a clip that plays on past the
// recording's end, and a page shell the player can't find its elements in.
import { assert, assertEquals, assertThrows } from "@std/assert"
import { join } from "node:path"
import { inflateSync } from "node:zlib"
import { lz4 } from "../backend/deps.ts"
import { handle } from "../backend/http.ts"
import { buildPreview, CUT_REACH } from "../backend/recordings/cloud_preview.ts"
import { encode as lcmEncode } from "../backend/replay/lcm.ts"
import { decodeImage } from "../backend/replay/payload.ts"
import { INFO } from "../backend/routes.ts"
import { makeServices } from "../backend/services.ts"
import {
    cleanJpeg,
    type Clip,
    CLIP_MAX_SECONDS,
    CLIP_TITLE_MAX,
    clipHtml,
    clipIn,
    clipOf,
    clipRobot,
    clipTitle,
    clipWindow,
    contentsOf,
    NoClip,
    NOWHERE,
    previewOptions,
} from "../backend/share/clip.ts"
import { closeAll } from "../backend/replay/player.ts"
import { openSource } from "../backend/replay/source.ts"
import { CLIP_FILE, clipRequest, NOTHING_THERE, PICTURES_OFF, shareRoutes } from "../backend/share/routes.ts"
import { FLOOR_BAND, HEIGHT_RAMP, STILL_SIZE, stillPng } from "../backend/share/still.ts"
import { contentsOf as contentLines, lidarNote } from "../frontend/share/contents.js"
import { mp4 } from "../frontend/share/mp4.js"
import { PICTURE_LASTS, pictureAt, VIDEO } from "../frontend/share/video.js"
import { recordingRobotKind } from "../frontend/src/replay/robot_kind.ts"
import { lengthFor, LENGTHS, lengthsFor, startFor } from "../frontend/src/share/clip_seconds.ts"
import { lcmTf, range, type StreamSpec, tempDir, writeDb, writeMcap } from "./fixtures.ts"

const T0 = 1_780_000_000
const text = (s: string) => new TextEncoder().encode(s)
const latin = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes)
const unbase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const segment = (marker: number, body: Uint8Array) =>
    new Uint8Array([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body])

/** A JPEG as a camera writes one: EXIF with a serial number, a comment, 8×8 pixels of scan, and bytes after its end. */
function jpeg(note: string): Uint8Array {
    return new Uint8Array([
        0xff,
        0xd8,
        ...segment(0xe0, text("JFIF\0\x01\x01\0\0\x01\0\x01\0\0")),
        ...segment(0xe1, text(`Exif\0\0BodySerialNumber=SN-0123456789 GPS=37.77,-122.41 ${note}`)),
        ...segment(0xfe, text(`comment ${note}`)),
        ...segment(0xdb, new Uint8Array(65).fill(1)),
        ...segment(0xc0, new Uint8Array([8, 0, 8, 0, 8, 1, 1, 0x11, 0])),
        ...segment(0xc4, new Uint8Array(20).fill(0)),
        ...segment(0xda, new Uint8Array([1, 1, 0, 0, 63, 0])),
        // scan data with a stuffed FF and a restart marker inside it
        ...[0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56],
        0xff,
        0xd9,
        ...text(`TRAILER ${note}`),
    ])
}

Deno.test("cleanJpeg keeps the picture and drops what a camera adds beside it", () => {
    const clean = cleanJpeg(jpeg("kitchen"))!
    const kept = latin(clean)
    for (const gone of ["Exif", "SN-0123456789", "GPS", "comment", "kitchen", "TRAILER", "JFIF"]) {
        assert(!kept.includes(gone), `${gone} is still in the picture`)
    }
    assertEquals([clean[0], clean[1]], [0xff, 0xd8])
    assertEquals([...clean.slice(-2)], [0xff, 0xd9])
    // tables, frame, scan header and every byte of the scan, in order
    const markers = [...kept.matchAll(/\xff([\xdb\xc0\xc4\xda])/g)].map((m) => m[1].charCodeAt(0))
    assertEquals(markers, [0xdb, 0xc0, 0xc4, 0xda])
    assert(kept.includes("\x12\xff\x00\x34\xff\xd0\x56\xff\xd9"), "the scan's bytes changed")
    assertEquals(cleanJpeg(clean), clean, "cleaning a clean picture changes nothing")
    // not a JPEG, or one that stops before its end: no picture rather than unknown bytes
    assertEquals(cleanJpeg(text("<html>")), null)
    assertEquals(cleanJpeg(jpeg("x").slice(0, 120)), null)
    assertEquals(cleanJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), null)
})

/** a preview as buildPreview returns one, with things a clip must not carry */
const preview = () => ({
    format: "dimos-spatial-preview-v2",
    duration_s: 5,
    t0: T0 + 10,
    name: "2026-11-10 kitchen run",
    path: "/Users/someone/recordings/kitchen/memory.db",
    origin: [1.234567, 2, 0.1],
    scale: 0.02,
    voxel: 0.05,
    bounds: [[0, 0, 0], [4, 4, 2]],
    streams: {
        lidar: { name: "_home_someone_livox_lidar", count: 900 },
        camera: { name: "front_door_camera", count: 400 },
        joystick: { name: "joy", count: 7 },
    },
    timing: { version: 1, streams: { camera: { first_s: 0 } } },
    trajectory: [[-0.2, 0, 0, 0, 0], [0, 1, 1, 0.3, 0.5], [2.5, 2, 1, 0.3, 0.6], [5.01, 3, 1, 0.3, 0.7]],
    map: btoa(String.fromCharCode(1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0)),
    scans: [{ t: -1, points: "AAAAAAAA" }, { t: 1, points: "AQACAAMA" }, { t: 6, points: "AAAAAAAA" }, {
        t: 2,
        points: "<script>",
    }],
    camera: [
        { t: -0.5, jpeg: btoa(latin(jpeg("before"))) },
        { t: 1.5, jpeg: btoa(latin(jpeg("inside"))) },
        { t: 3, jpeg: "bm90IGEganBlZw==" },
        { t: 7, jpeg: btoa(latin(jpeg("after"))) },
    ],
    thumb: 1,
    joy: [[1, [0.5, 0], [1, 0]]],
})

Deno.test("clipOf lets through only what the player draws", () => {
    const clip = clipOf(preview(), { start: T0 + 10, seconds: 5, camera: false })
    assertEquals(Object.keys(clip).sort(), [
        "bounds",
        "camera",
        "duration_s",
        "format",
        "joy",
        "map",
        "origin",
        "scale",
        "scans",
        "streams",
        "thumb",
        "trajectory",
        "voxel",
    ])
    // no scan or pose from outside the seconds, nothing that isn't packed points
    assertEquals(clip.scans, [{ t: 1, points: "AQACAAMA" }])
    assertEquals(clip.trajectory.map((pose) => pose[0]), [0, 2.5])
    // camera pictures only when asked for
    assertEquals(clip.camera, [])
    assertEquals(clip.thumb, null)
    assertEquals(clip.joy, [])
    // what the streams are, not what they were called
    assertEquals(clip.streams, { lidar: { name: "lidar", count: 1 }, odom: { name: "odometry", count: 2 } })
    const json = JSON.stringify(clip)
    for (
        const gone of ["kitchen", "someone", "front_door", "livox", "memory.db", String(T0), "t0", "timing", 'joy":[[']
    ) {
        assert(!json.includes(gone), `${gone} is in the clip`)
    }
    assertEquals(contentsOf(clip), {
        seconds: 5,
        mapPoints: 2,
        scans: 1,
        scanPoints: 1,
        poses: 2,
        cameraFrames: 0,
        cameraBytes: 0,
    })

    const withCamera = clipOf(preview(), { start: T0 + 10, seconds: 5, camera: true })
    // the one picture inside the seconds that is a JPEG, without its metadata
    assertEquals(withCamera.camera.map((shot) => shot.t), [1.5])
    const picture = latin(unbase64(withCamera.camera[0].jpeg))
    assert(!/Exif|SN-0123456789|GPS|inside|TRAILER/.test(picture))
    assertEquals(withCamera.streams.camera, { name: "camera", count: 1 })

    assertThrows(() => clipOf({ format: "something-else" }, { start: 0, seconds: 5, camera: false }))
})

/** the places clipHtml fills, as the built page has them (frontend/share/player.html) */
const MODEL = `{"name":"Unitree Go2","parts":[]}`
const PAGE = `<!DOCTYPE html><title>Robot clip · dimOS</title><h1 id="clip-still-title" hidden></h1>` +
    `<img id="clip-still-picture" alt="map" /><p id="clip-still-line">A picture of a 3D clip.</p>` +
    `<script type="application/json" id="clip-data">null</script>` +
    `<script type="application/json" id="clip-robot">${MODEL}</script><p>after</p>`

Deno.test("clipHtml puts the clip where the page reads it, and nothing in it can end the script", () => {
    const clip = clipOf(preview(), { start: T0 + 10, seconds: 5, camera: true })
    const html = clipHtml(PAGE, clip)
    assertEquals(clipIn(html), clip)
    assert(
        html.startsWith("<!DOCTYPE html><title>Robot clip · dimOS</title>") && html.endsWith("</script><p>after</p>"),
    )
    // even a clip made by hand with markup in it stays data
    const odd = { ...clip, streams: { lidar: { name: "</script><script>alert(1)</script><!--", count: 1 } } } as Clip
    const oddHtml = clipHtml(PAGE, odd)
    assertEquals(clipIn(oddHtml), odd)
    assertEquals(oddHtml.match(/<\/script>/g)?.length, 2)
    assert(!oddHtml.includes("<!--"))
    // "$&" and friends in the data are not replacement patterns
    assertEquals(clipIn(clipHtml(PAGE, { ...clip, map: "$&$1$'" })).map, "$&$1$'")
    assertThrows(() => clipHtml("<p>no place for a clip</p>", clip))
    assertThrows(() => clipHtml(PAGE.replace(`<img id="clip-still-picture" alt="map" />`, ""), clip))
    assertThrows(() => clipIn("<p>not a clip</p>"))
    // where scripts don't run the page is a picture of the clip and the page's line about it. A clip of a camera
    // alone has no map and no path to draw one of: no picture, and a line that says so
    assert(html.includes(`id="clip-still-picture" src="data:image/png;base64,`))
    assert(html.includes(`<p id="clip-still-line">A picture of a 3D clip.</p>`))
    const cameraOnly = { ...clip, map: "", scans: [], trajectory: [] }
    const flat = clipHtml(PAGE, cameraOnly)
    assert(flat.includes(`<img id="clip-still-picture" hidden alt="map" />`) && !flat.includes("data:image/png"))
    assert(/<p id="clip-still-line">A clip of a robot's camera[^<]* It has no map and no path[^<]*<\/p>/.test(flat))
    assertEquals(clipIn(flat), cameraOnly)
    // a path alone is something to draw
    assert(clipHtml(PAGE, { ...cameraOnly, trajectory: clip.trajectory }).includes(`src="data:image/png;base64,`))
})

Deno.test("a Go2's model stays in a clip of a Go2 and in no other", async () => {
    const clip = clipOf(preview(), { start: T0 + 10, seconds: 5, camera: false })
    const model = (html: string) => /id="clip-robot">([^<]*)</.exec(html)![1]
    assertEquals(model(clipHtml(PAGE, clip, "go2")), MODEL)
    assertEquals(model(clipHtml(PAGE, clip, null)), "null")
    assertEquals(model(clipHtml(PAGE, clip)), "null")
    assert(!clipHtml(PAGE, clip).includes("Unitree"))
    // no poses, no robot: the model stays out, and the file's list of contents promises neither it nor a pointer
    const still = { ...clip, trajectory: [] }
    assertEquals(model(clipHtml(PAGE, still, "go2")), "null")
    const line = (of: Clip, robot: string) => Object.fromEntries(contentLines(of, JSON.parse(robot)))["Robot model"]
    assertEquals(line(clip, `{"name":"Unitree Go2","parts":[{}]}`), "Unitree Go2, with its licence")
    assertEquals([line(clip, "null"), line(still, "null")], ["none, a pointer instead", "none"])

    // which recordings are a Go2's: by TF frame, then by name, as the Replayer decides which robot to draw
    const cases: [string, string[], "go2" | null][] = [
        ["go2_hongkong_office.db", [], "go2"],
        ["2026-12-01-unitree-go2/memory.db", [], "go2"],
        ["office-go2-sim/memory.db", [], "go2"],
        ["walk.db", ["world", "base_link", "FL_hip"], "go2"],
        ["walk.db", ["/go2_odom"], "go2"],
        ["kitchen run.db", [], null],
        ["walk.db", ["world", "base_link", "camera_optical"], null],
        // go2 only as a word of its own: a recording from Chicago is nobody's Go2, whatever its frames are
        ["chicago2.db", [], null],
        ["chicago2.db", ["pelvis", "torso_link4"], null],
        ["2026-12-01-chicago2/memory.db", [], null],
        ["logo2 go2s.db", [], null],
        // a dog that isn't a Go2, a humanoid, a wheeled robot: a pointer
        ["spot_walk.db", [], null],
        ["g1_stairs.db", ["pelvis"], null],
        ["r1pro.mcap", ["torso_link4"], null],
    ]
    for (const [name, frames, robot] of cases) {
        assertEquals(clipRobot(name, frames), robot, `${name} ${frames}`)
        if (robot === "go2") {
            assertEquals(recordingRobotKind({ frames, name })?.kind, "dog", `the Replayer draws no dog for ${name}`)
        }
    }
    // scripts/share_clip.ts goes by the frames too, as the app does: "kitchen run.db" with a Go2's frames is a Go2's
    const tf = {
        name: "tf_static",
        payload: "dimos.msgs.tf2_msgs.TFMessage.TFMessage",
        times: [T0],
        blob: () => lcmTf("go2_base", "FL_hip"),
    }
    for (const [clouds, robot] of [[[lidar()], "pointer"], [[lidar(), tf], "go2"]] as const) {
        const { dir, path } = await recording({ clouds: [...clouds] })
        const told = await shareClip(dir, path, "--at", "10", "--seconds", "5")
        assertEquals([told.code, JSON.parse(told.said).robot], [0, robot])
    }

    // the model the build puts into the page: a Go2 of at most 300 KB, with the licence it comes under
    const go2 = JSON.parse(Deno.readTextFileSync(new URL("../frontend/share/robots/go2.json", import.meta.url)))
    const inPage = JSON.stringify(go2).length
    assert(inPage <= 300_000, `the Go2 is ${inPage} bytes in a clip`)
    const license = Deno.readTextFileSync(new URL("../frontend/share/robots/go2.LICENSE", import.meta.url))
    assertEquals(go2.license, license.trim())
    assert(
        license.includes("Unitree Robotics") && license.includes("Redistribution and use in source and binary forms"),
    )
    assert(go2.parts.length >= 3 && go2.ground > 0.2 && go2.ground < 0.4)
    for (const part of go2.parts) {
        const points = unbase64(part.positions).length / 6
        const corners = new Uint16Array(unbase64(part.triangles).buffer)
        assert(/^#[0-9a-f]{6}$/.test(part.color) && corners.length % 3 === 0)
        assert(corners.every((corner) => corner < points), "a triangle points past the model's points")
    }
})

Deno.test("a title is in the file only when one was typed, as one clean line", () => {
    assertEquals(
        clipTitle("  Our Go2 finds\tits way\n through the office  "),
        "Our Go2 finds its way through the office",
    )
    assertEquals(clipTitle("a\u202eb\u0000c\u2028d"), "a b c d")
    assertEquals(clipTitle(undefined), "")
    assertEquals(clipTitle(42), "")
    assertEquals([...clipTitle("é".repeat(200))].length, CLIP_TITLE_MAX)
    assertEquals(clipRequest(String(T0), 5, "1", "  \n "), { start: T0, seconds: 5, camera: true })
    assertEquals(clipRequest(String(T0), 5, "", " A walk "), { start: T0, seconds: 5, camera: false, title: "A walk" })

    const plain = clipOf(preview(), { start: T0 + 10, seconds: 5, camera: false })
    assert(!("title" in plain))
    const html = clipHtml(PAGE, plain)
    assert(
        html.includes("<title>Robot clip · dimOS</title>") && html.includes(`<h1 id="clip-still-title" hidden></h1>`),
    )

    const title = `Tom & "Rex" <b>walk</b> $& </title><script>alert(1)</script>`
    const named = clipOf(preview(), { start: T0 + 10, seconds: 5, camera: false, title })
    assertEquals(named.title, title)
    const namedHtml = clipHtml(PAGE, named)
    assertEquals(clipIn(namedHtml).title, title)
    const safe =
        "Tom &amp; &quot;Rex&quot; &lt;b&gt;walk&lt;/b&gt; $&amp; &lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;"
    assert(namedHtml.includes(`<title>${safe} · dimOS</title>`))
    assert(namedHtml.includes(`<h1 id="clip-still-title">${safe}</h1>`))
    assertEquals(namedHtml.match(/<script/g)?.length, 2)
    // nothing but the title differs between the two files
    assertEquals(namedHtml.replaceAll(safe, "").length < namedHtml.length, true)
    assertEquals(contentsOf(named), contentsOf(plain))
})

/** a PNG's size, palette and rows of palette indexes; throws when a chunk's checksum or the layout is wrong */
function readPng(bytes: Uint8Array) {
    assertEquals([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const view = new DataView(bytes.buffer, bytes.byteOffset)
    const chunks: Record<string, Uint8Array> = {}
    const order: string[] = []
    for (let at = 8; at < bytes.length;) {
        const length = view.getUint32(at)
        const kind = latin(bytes.subarray(at + 4, at + 8))
        chunks[kind] = bytes.subarray(at + 8, at + 8 + length)
        order.push(kind)
        at += 12 + length
    }
    const header = new DataView(chunks.IHDR.buffer, chunks.IHDR.byteOffset)
    const [width, height] = [header.getUint32(0), header.getUint32(4)]
    assertEquals([...chunks.IHDR.subarray(8)], [8, 3, 0, 0, 0])
    const raw = new Uint8Array(inflateSync(chunks.IDAT))
    assertEquals(raw.length, (width + 1) * height)
    const rows = [...Array(height).keys()].map((y) => raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)))
    const palette = [...Array(chunks.PLTE.length / 3).keys()].map((i) => [...chunks.PLTE.subarray(i * 3, i * 3 + 3)])
    return { width, height, order, palette, rows }
}

Deno.test("the still picture is the clip's map from above in the player's colours, and nothing else", async () => {
    const hex = (color: number[]) => "#" + color.map((v) => v.toString(16).padStart(2, "0")).join("")
    // a floor 4 m long, a wall 1.5 m high along its far side, and the robot walking beside it
    const points: number[] = []
    for (let x = 0; x < 80; x++) {
        for (let y = 0; y < 40; y++) {
            points.push(x * 0.05 + 0.025, y * 0.05 + 0.025, 0.025)
        }
        for (let z = 1; z < 30; z++) {
            points.push(x * 0.05 + 0.025, 1.975, z * 0.05 + 0.025)
        }
    }
    const packed = new Int16Array(points.map((value) => Math.round(value / 0.025)))
    let text = ""
    for (const byte of new Uint8Array(packed.buffer)) {
        text += String.fromCharCode(byte)
    }
    const clip = clipOf({
        ...preview(),
        origin: [0, 0, 0],
        scale: 0.025,
        voxel: 0.05,
        map: btoa(text),
        trajectory: [[0, 0.5, 1, 0.3, 0], [5, 3.5, 1, 0.3, 0]],
    }, { start: T0, seconds: 5, camera: true })
    const still = readPng(stillPng(clip))
    assertEquals([still.width, still.height], STILL_SIZE)
    // its header, palette and pixels: no text, no time, no profile
    assertEquals(still.order, ["IHDR", "PLTE", "IDAT", "IEND"])
    const seen = new Set(still.rows.flatMap((row) => [...new Set(row)]))
    const colors = new Set([...seen].map((index) => hex(still.palette[index])))
    // the stage, the floor in the ramp's first colour, the wall's top in its last, the path and the robot
    for (const color of ["#070a12", HEIGHT_RAMP[0][1], HEIGHT_RAMP[HEIGHT_RAMP.length - 1][1], "#ffd166", "#ffffff"]) {
        assert(colors.has(color), `the still has no ${color}`)
    }
    // the floor is one colour with no gaps from the map's left edge to its right (along a row clear of the path and
    // the robot, which are on the middle one)
    const middle = still.rows[(still.height >> 1) + 150]
    const floor = still.palette.findIndex((color) => hex(color) === HEIGHT_RAMP[0][1])
    const first = middle.indexOf(floor)
    const last = middle.lastIndexOf(floor)
    assert(last - first > 800, "the map doesn't fill the picture")
    assert(middle.subarray(first, last).every((index) => index !== 0), "the floor has gaps")
    // the same clip is the same picture, and the camera is no part of it
    assertEquals(stillPng(clip), stillPng({ ...clip, camera: [], thumb: null }))
    const html = clipHtml(PAGE, clip)
    assert(html.includes(`<img id="clip-still-picture" src="data:image/png;base64,`))

    // the colours are the player's own: its ramp and the band it gives the floor
    const player = await Deno.readTextFile(new URL("../frontend/share/inspector.js", import.meta.url))
    const ramp = /const HEIGHT_RAMP = (\[\[.*\]\]);/.exec(player)![1].replaceAll("1 / 3", "0.3333").replaceAll(
        "2 / 3",
        "0.6667",
    )
    assertEquals(JSON.parse(ramp), HEIGHT_RAMP.map(([at, color]) => [Math.round(at * 1e4) / 1e4, color]))
    assertEquals(Number(/const FLOOR_BAND = ([\d.]+);/.exec(player)![1]), FLOOR_BAND)
})

Deno.test("the MP4 around a browser's frames: each frame where the index says, no dates, no box beside the video", () => {
    const samples = [...Array(45).keys()].map((i) => ({ data: new Uint8Array(100 + i).fill(i + 1), key: i % 30 === 0 }))
    const description = new Uint8Array([1, 0x42, 0xe0, 0x1f, 0xff, 0xe1, 0, 2, 0x67, 0x42, 1, 0, 2, 0x68, 0xce])
    const colorSpace = { primaries: "bt709", transfer: "iec61966-2-1", matrix: "bt709", fullRange: true }
    const file: Uint8Array = mp4({ width: 1280, height: 720, fps: 30, samples, description, colorSpace })
    const view = new DataView(file.buffer)
    const inside = new Set(["moov", "trak", "mdia", "minf", "dinf", "stbl"])
    const boxes: Record<string, Uint8Array> = {}
    const order: string[] = []
    const walk = (from: number, to: number) => {
        for (let at = from; at < to;) {
            const size = view.getUint32(at)
            const type = latin(file.subarray(at + 4, at + 8))
            assert(size >= 8 && at + size <= to, `the ${type} box runs past its parent`)
            boxes[type] = file.subarray(at + 8, at + size)
            order.push(type)
            if (inside.has(type)) {
                walk(at + 8, at + size)
            } else if (type === "stsd") {
                walk(at + 16, at + size)
            } else if (type === "avc1") {
                walk(at + 8 + 78, at + size)
            }
            at += size
        }
    }
    walk(0, file.length)
    // the index before the frames, one video track, and nothing that could name a tool, a time or a place
    assertEquals(
        order.join(" "),
        "ftyp moov mvhd trak tkhd mdia mdhd hdlr minf vmhd dinf dref stbl stsd avc1 avcC colr stts stss stsc stsz stco mdat",
    )
    const words = (type: string) => {
        const body = boxes[type]
        const data = new DataView(body.buffer, body.byteOffset, body.byteLength)
        return [...Array(body.length >> 2).keys()].map((i) => data.getUint32(i * 4))
    }
    // [version and flags, made, changed, units a second, length]: never made, never changed, 45 frames of 1/30 s
    assertEquals(words("mvhd").slice(0, 5), [0, 0, 0, 30000, 45000])
    assertEquals(words("mdhd").slice(0, 5), [0, 0, 0, 30000, 45000])
    assertEquals(words("tkhd").slice(0, 6), [3, 0, 0, 1, 0, 45000])
    assertEquals(words("tkhd").slice(-2), [1280 << 16, 720 << 16])
    assertEquals(words("stts"), [0, 1, 45, 1000])
    assertEquals(words("stss"), [0, 2, 1, 31])
    assertEquals(words("stsz").slice(0, 3), [0, 0, 45])
    assertEquals(words("stsz").slice(3), samples.map((sample) => sample.data.length))
    const offsets = words("stco").slice(2)
    assertEquals(offsets.length, 45)
    samples.forEach((sample, i) => {
        assertEquals(
            file.subarray(offsets[i], offsets[i] + sample.data.length),
            sample.data,
            `frame ${i} isn't where stco says`,
        )
    })
    assertEquals(offsets[44] + samples[44].data.length, file.length)
    assertEquals(boxes.avcC, description)
    assertEquals([...boxes.colr], [...text("nclx"), 0, 1, 0, 13, 0, 1, 0x80])
    // an encoder that doesn't say its colours: no colr box, and the rest the same
    const plain: Uint8Array = mp4({ width: 1280, height: 720, fps: 30, samples, description, colorSpace: null })
    assertEquals(plain.length, file.length - 19)
})

// ── a recording: 30 s of lidar (10 Hz), odometry (20 Hz) and a jpeg camera (15 Hz), each message knowing its number ──

const CLOUD = "dimos.msgs.sensor_msgs.PointCloud2.PointCloud2"
/**
 * A cloud of the scans with these numbers. The robot walks along x at 1.25 m/s, and a scan's points all sit where it is
 * when the scan is taken: at x = (its number + 0.5) / 8, an eighth of a metre on from the scan before, so a point says
 * which scan it came from. `at`: where on its map the recording lies (whole metres on binary fractions: float32 holds
 * the sums exactly, so the same scene elsewhere on the map is the same scene), or where each of its scans does.
 * `frame`: the frame it says it is in.
 */
const cloud = (numbers: number[], at: number[] | ((n: number) => number[]) = [0, 0, 0], frame = "world") => {
    const lies = typeof at === "function" ? at : () => at
    const points = new Float32Array(
        numbers.flatMap((n) =>
            [1, 5, 9, 13].flatMap((y) => [(n + 0.5) / 8 + lies(n)[0], y / 64 + lies(n)[1], 0.1875 + lies(n)[2]])
        ),
    )
    return lcmEncode("sensor_msgs.PointCloud2", {
        header: { frame_id: frame },
        height: 1,
        width: points.length / 3,
        fields: ["x", "y", "z"].map((name, i) => ({ name, offset: i * 4, datatype: 7, count: 1 })),
        is_bigendian: false,
        point_step: 12,
        row_step: points.length * 4,
        data: new Uint8Array(points.buffer),
        is_dense: true,
    })
}
const pose = (n: number, at = [0, 0, 0], frame = "world") =>
    lcmEncode("geometry_msgs.PoseStamped", {
        header: { frame_id: frame },
        pose: { position: { x: n / 16 + at[0], y: at[1], z: 0.3 + at[2] }, orientation: { w: 1 } },
    })
/** a camera message that holds this picture, as dimos's jpeg codec writes one: an Image whose encoding says jpeg */
const picture = (data: Uint8Array) =>
    lcmEncode("sensor_msgs.Image", { header: { frame_id: "camera" }, width: 8, height: 8, encoding: "jpeg", data })
const frame = (n: number) => picture(jpeg(`frame-${n}`))
/** a camera whose pictures stop before their end (a write that was cut off): JPEGs nothing can read */
const BROKEN_CAMERA = { blob: (n: number) => picture(jpeg(`frame-${n}`).slice(0, 120)) }

/** a cloud stream of ten messages a second: `holds` says which scans message n carries (a lidar's: its own, [n]) */
const lidar = (holds: (n: number) => number[] = (n) => [n], at?: number[], frame?: string): StreamSpec => ({
    name: "lidar",
    payload: CLOUD,
    times: range(T0, 300, 0.1),
    blob: (n) => cloud(holds(n), at, frame),
})

/**
 * `at`: where on its map it lies; `clouds`: its cloud streams (a lidar's single scans); `odom`: the pose of message n
 * (the robot's walk), or false for a recording without poses; `camera`: its camera's message n and how the stream is
 * stored, or false for a recording without a camera
 */
async function recording(
    { at, clouds = [lidar(undefined, at)], odom = (n) => pose(n, at), camera = { blob: frame } }: {
        at?: number[]
        clouds?: StreamSpec[]
        odom?: false | ((n: number) => Uint8Array)
        camera?: false | Pick<StreamSpec, "blob" | "codec">
    } = {},
) {
    const dir = await tempDir()
    const path = join(dir, "kitchen run.db")
    writeDb(path, [
        ...clouds,
        ...(odom
            ? [{
                name: "odom",
                payload: "dimos.msgs.geometry_msgs.PoseStamped.PoseStamped",
                times: range(T0, 600, 0.05),
                blob: odom,
            }]
            : []),
        ...(camera
            ? [{
                name: "color_image",
                payload: "dimos.msgs.sensor_msgs.Image.Image",
                times: range(T0, 450, 1 / 15),
                ...camera,
            }]
            : []),
    ])
    return { dir, path }
}

/** packed clouds as metres: x, y, z, … in the clip's own places */
function metres(clip: { origin: number[]; scale: number }, packed: string[]): number[] {
    return packed.flatMap((points) => {
        const bytes = unbase64(points)
        return [...new Int16Array(bytes.buffer, 0, bytes.length >> 1)].map((step, i) =>
            clip.origin[i % 3] + step * clip.scale
        )
    })
}

/**
 * The scans whose points packed clouds hold: a point's eighths of a metre along x, counted from `x0`, where on the
 * recording's map the clip's places count from (12.5 m: where the robot is 10 s in).
 */
function scanNumbers(clip: { origin: number[]; scale: number }, packed: string[], x0 = 12.5): number[] {
    const xs = metres(clip, packed).filter((_, i) => i % 3 === 0)
    return [...new Set(xs.map((x) => Math.floor((x + x0) * 8)))].sort((a, b) => a - b)
}

/** every number for a place in a clip: its origin, its bounds, its path and each point of its map and scans */
const placesOf = (clip: Clip) => [
    ...clip.origin,
    ...clip.bounds.flat(),
    ...clip.trajectory.flatMap((pose) => pose.slice(1, 4)),
    ...metres(clip, [clip.map, ...clip.scans.map((scan) => scan.points)]),
]

/** how far the furthest point of a clip's scans lies from the robot at that scan's moment (its last pose by then) */
function reachOf(clip: Clip): number {
    let reach = 0
    for (const scan of clip.scans) {
        const robot = clip.trajectory.findLast((pose) => pose[0] <= scan.t) ?? clip.trajectory[0] ?? [0, 0, 0, 0]
        const xyz = metres(clip, [scan.points])
        for (let i = 0; i < xyz.length; i += 3) {
            reach = Math.max(reach, Math.hypot(xyz[i] - robot[1], xyz[i + 1] - robot[2], xyz[i + 2] - robot[3]))
        }
    }
    return reach
}

Deno.test("a clip holds every message recorded in its seconds and none from outside them", async () => {
    const { path } = await recording()
    const request = { start: T0 + 10, seconds: 5, camera: true }
    const cut = (await buildPreview(path, previewOptions(request)))!
    const clip = clipOf(cut, request)
    assertEquals(clip.duration_s, 5)
    // lidar messages 100..149, odometry 200..299, camera frames 150..224 were recorded in [10 s, 15 s)
    assertEquals(clip.scans.length, 50)
    assertEquals(clip.trajectory.length, 100)
    assertEquals(clip.camera.length, 75)
    for (const { t } of [...clip.scans, ...clip.camera, ...clip.trajectory.map((p) => ({ t: p[0] }))]) {
        assert(t >= 0 && t < 5, `something at ${t} s`)
    }
    // places count from where the robot is when the clip starts (x = 12.5 m on its map): [t, x, y, z, yaw]
    assertEquals(clip.trajectory[0], [0, 0, 0, 0, 0])
    assertEquals(clip.trajectory.at(-1), [4.95, 6.188, 0, 0, 0])
    // every point is stored exactly at the centre of its voxel, an odd number of half voxels along each axis: cubes
    // drawn there touch, where a centimetre off they would gap and overlap in turn
    assertEquals(clip.scale, clip.voxel! / 2)
    for (const packed of [clip.map, ...clip.scans.map((scan) => scan.points)]) {
        const bytes = unbase64(packed)
        new Int16Array(bytes.buffer, 0, bytes.length >> 1).forEach((step, i) => {
            const halves = clip.origin[i % 3] / clip.scale + step
            assert(Math.abs(halves - Math.round(halves)) < 1e-6 && Math.abs(Math.round(halves) % 2) === 1, `${halves}`)
        })
    }
    // the map is built from those scans only: no point of an earlier or later scan
    assertEquals(scanNumbers(clip, [clip.map]), range(100, 50, 1))
    assertEquals(scanNumbers(clip, clip.scans.map((scan) => scan.points)), range(100, 50, 1))
    // the pictures are the recorded ones (the preview carries them whole), and the clip's have lost their metadata
    const recorded = (cut.camera as { jpeg: string }[]).map((shot) => latin(unbase64(shot.jpeg)).match(/frame-\d+/)![0])
    assertEquals(recorded, range(150, 75, 1).map((n) => `frame-${n}`))
    assert(!/frame-|Exif|SN-0123456789|TRAILER/.test(clip.camera.map((shot) => atob(shot.jpeg)).join("")))
    // points sit at the centres of the voxels the clip says it has
    assertEquals(clip.voxel, 0.05)
    const bytes = unbase64(clip.map)
    const xyz = new Int16Array(bytes.buffer, 0, bytes.length >> 1)
    for (let i = 0; i < xyz.length; i++) {
        const world = clip.origin[i % 3] + xyz[i] * clip.scale
        assert(
            Math.abs(world - (Math.floor(world / 0.05) + 0.5) * 0.05) <= 0.011,
            `a point off its voxel centre: ${world}`,
        )
    }
    // nothing of where it came from, and nothing was left out for lying off the robot's path
    const json = JSON.stringify(clip)
    for (const gone of ["kitchen", "color_image", path, String(T0), "lidar_off_path"]) {
        assert(!json.includes(gone), `${gone} is in the clip`)
    }
    assert(reachOf(clip) < 1, "a scan lies away from the robot")
})

Deno.test("a clip doesn't say where on its map the robot was: the same seconds elsewhere are the same clip", async () => {
    const request = { start: T0 + 10, seconds: 5, camera: false }
    const cut = async (made: Parameters<typeof recording>[0]) =>
        clipOf((await buildPreview((await recording(made)).path, previewOptions(request)))!, request)
    const here = await cut({})
    // 1234 m east, 987 m south and 12 m up on its map: byte for byte the clip from the map's own zero
    const there = await cut({ at: [1234, -987, 12] })
    assertEquals(JSON.stringify(there), JSON.stringify(here))
    assertEquals(there.trajectory[0].slice(1, 4), [0, 0, 0])
    // no place in it is further off than the robot walks in those seconds
    assert(placesOf(there).every((v) => Math.abs(v) < 7), "a place in the clip is a place on the map")
    // no poses: places count from the foot of the first scan (scan 100, at x = 12.5625 m on its map), and no robot's
    // path is made up for it
    const blind = await cut({ at: [1234, -987, 12], odom: false })
    assertEquals(blind.trajectory, [])
    assertEquals("odom" in blind.streams, false)
    assertEquals(scanNumbers(blind, [blind.map], 12.5625), range(100, 50, 1))
    assertEquals(JSON.stringify(blind), JSON.stringify(await cut({ odom: false })))
})

/** `scripts/share_clip.ts` on a recording, with `dir` as the built frontend (PAGE as its player page) */
async function shareClip(dir: string, path: string, ...args: string[]) {
    await Deno.mkdir(join(dir, "share"), { recursive: true })
    await Deno.writeTextFile(join(dir, "share", "player.html"), PAGE)
    const script = new URL("../scripts/share_clip.ts", import.meta.url).pathname
    const out = await new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", "--frozen", script, path, "--out", join(dir, "clip.html"), "--frontend", dir, ...args],
        env: { DENO_NO_UPDATE_CHECK: "1", NO_COLOR: "1" },
    }).output()
    return { code: out.code, said: new TextDecoder().decode(out.code ? out.stderr : out.stdout) }
}

/** what a clip's lidar holds, as the page, the route, the dialog and the README say it */
const LIDAR_HOLDS =
    "The lidar shows what was within 20 m of the robot, and that can include things it saw before these seconds."
const unwrapped = (text: string) => text.replace(/\s+/g, " ")

/** a real place's coordinates, as a map frame carries them: nothing of them may get into a file */
const SOMEWHERE = [543212, 4187654, 0]

Deno.test("a clip holds only what lay within 20 m of the robot, whichever frame or stream it came in", async () => {
    const request = { start: T0 + 10, seconds: 5, camera: false }
    const made = async (spec: Parameters<typeof recording>[0]) => (await recording(spec)).path
    const cut = async (path: string, asked = request) =>
        clipOf((await buildPreview(path, previewOptions(asked)))!, asked)
    /** what a clip's list says of its lidar, and whether every place in it is as near as a five-second walk */
    const said = (clip: Clip) => Object.fromEntries(contentLines(clip))["Lidar map"]
    const near = (clip: Clip) => placesOf(clip).every((place) => Math.abs(place) < 7)
    /** what that list calls the clip's still picture */
    const still = (clip: Clip) =>
        Object.fromEntries(contentLines(clip, null, "data:image/png;base64,AAAA"))["Still picture"]

    // odometry around zero and the lidar in the map's frame, with no transform between the two: the lidar lies far off
    // the robot's path, so none of it is in the clip, and the clip says so
    const apart = await cut(
        await made({ clouds: [lidar(undefined, SOMEWHERE, "map")], odom: (n) => pose(n, [0, 0, 0], "odom") }),
    )
    assertEquals([apart.scans.length, apart.map, apart.trajectory.length], [0, "", 100])
    assertEquals([apart.lidar_off_path, said(apart)], [true, "left out, it doesn't fit the robot's path"])
    assertEquals(contentsOf(apart).lidar, "left out, it doesn't fit the robot's path")
    // with no map to draw, its still picture is of the path
    assertEquals(still(apart), "the path from above · 1 kB")
    assert(near(apart), "the map's coordinates are in the clip")

    // poses that change their frame two seconds into the clip, from odom to the map's: only the ones in the frame of
    // the first count, and the lidar, which is in that frame too, stays whole
    const turning = await made({
        clouds: [lidar(undefined, [0, 0, 0], "odom")],
        odom: (n) => n < 240 ? pose(n, [0, 0, 0], "odom") : pose(n, SOMEWHERE, "map"),
    })
    const turned = await cut(turning)
    assertEquals([turned.trajectory.length, turned.trajectory.at(-1)![0], turned.scans.length], [40, 1.95, 50])
    assertEquals(["lidar_off_path" in turned, near(turned), still(turned)], [false, true, "the map from above · 1 kB"])
    // a clip from after the change counts from its own first pose, in the map's frame: now the lidar is the stranger
    const after = await cut(turning, { ...request, start: T0 + 14 })
    assertEquals([after.trajectory.length, after.scans.length, after.lidar_off_path], [100, 0, true])
    assert(near(after), "the map's coordinates are in the clip")

    // a rolling map: every message holds the last 200 scans, 25 m of the robot's way. 24 s in (the robot is at
    // x = 30 m), a clip has of each message what lay within 20 m of the robot then, its last 161 scans
    const rolling = await cut(
        await made({ clouds: [lidar((n) => range(Math.max(0, n - 199), Math.min(n + 1, 200), 1))] }),
        { ...request, start: T0 + 24 },
    )
    assertEquals(rolling.scans.length, 50)
    rolling.scans.forEach((scan, k) => assertEquals(scanNumbers(rolling, [scan.points], 30), range(80 + k, 161, 1)))
    assertEquals(scanNumbers(rolling, [rolling.map], 30), range(80, 210, 1))
    assert(reachOf(rolling) > 19.9 && reachOf(rolling) < 20.05, `${reachOf(rolling)} m`)

    // a map that is full from its first message, 150 m of corridor once a second: the 40 m of it around the robot
    const corridor = range(-400, 1200, 1)
    const full = await cut(await made({ clouds: [{ ...lidar(() => corridor), times: range(T0, 30, 1) }] }))
    assertEquals(full.scans.length, 5)
    full.scans.forEach((scan, k) => assertEquals(scanNumbers(full, [scan.points]), range(10 * k - 60, 320, 1)))
    assertEquals(scanNumbers(full, [full.map]), range(-60, 360, 1))
    assert(reachOf(full) > 19.9 && reachOf(full) < 20.05, `${reachOf(full)} m`)

    // a robot that stands still (at x = 12.5 m), and a lidar that sees 40 cells of the room around it and then, from
    // 12.5 s on, 50: each message holds what the ones before it held, as a mapper's do, and is the lidar all the same
    const room = (cells: number) => range(0, cells, 1).map((cell) => cell * 4)
    const standing = await cut(
        await made({ clouds: [lidar((n) => room(n < 125 ? 40 : 50))], odom: () => pose(200) }),
    )
    assertEquals(
        standing.scans.map((scan) => scanNumbers(standing, [scan.points]).length),
        [...Array(25).fill(40), ...Array(25).fill(50)],
    )
    assertEquals(scanNumbers(standing, [standing.map]), room(50))
    assertEquals(standing.trajectory.at(-1), [4.95, 0, 0, 0, 0])
})

Deno.test("seconds that hold a place out of a robot's reach have no clip, and a line that says why", async () => {
    // poses that jump inside their one frame, to a real place's coordinates, and the lidar with them: every point is
    // near the robot and every pose in the first one's frame, and still the file would say where on its map it was
    const { dir, path } = await recording({
        clouds: [{ ...lidar(), blob: (n) => cloud([n], n < 120 ? [0, 0, 0] : SOMEWHERE) }],
        odom: (n) => pose(n, n < 240 ? [0, 0, 0] : SOMEWHERE),
    })
    const request = { start: T0 + 10, seconds: 5, camera: false }
    const clip = clipOf((await buildPreview(path, previewOptions(request)))!, request)
    assertEquals([clip.scans.length, clip.trajectory.length], [50, 100])
    const refused = assertThrows(() => clipHtml(PAGE, clip), NoClip)
    assertEquals(
        refused.message,
        "a place in those seconds lies 4,187,654 m from where the clip starts, further than a robot gets in 5 s " +
            "(poses that jump do this): the file would say where on its map the robot was",
    )
    // the endpoint and the command line answer with that line, and with no file
    const routes = shareRoutes(
        makeServices({ recordingsDir: dir, dataDir: await tempDir(), desktopUrl: "", appName: "dim-recordings" }),
        () => Promise.resolve(PAGE),
    )
    const get = async (seconds: number) =>
        (await handle(
            new Request(`http://app/api/replay/kitchen%20run.db/clip?start=${T0 + 10}&seconds=${seconds}`),
            routes,
            INFO,
        ))!
    const answer = await get(5)
    assertEquals([answer.status, (await answer.json()).error], [409, refused.message])
    const told = await shareClip(dir, path, "--at", "10", "--seconds", "5")
    assertEquals([told.code, told.said.trim()], [1, `no clip: ${refused.message}`])
    assertEquals(await Deno.stat(join(dir, "clip.html")).then(() => "a file", () => "no file"), "no file")
    // the seconds before the jump are a clip like any other
    assertEquals((await get(1.5)).status, 200)
    await closeAll()

    // the look is at every number for a place: a pose, the origin, a corner of the bounds, a point. In 5 s a robot
    // gets 50 m (10 m/s), and its lidar reaches 20 m further
    const whole = clipOf(preview(), { start: T0, seconds: 5, camera: false })
    clipHtml(PAGE, { ...whole, origin: [0, -70, 0], bounds: [[-70, 0, 0], [4, 70, 2]] })
    for (
        const far of [
            { trajectory: [[0, 0, 0, 0, 0], [5, 0, -70.5, 0, 0]] },
            { origin: [0, 71, 0] },
            { bounds: [[0, 0, -90], [4, 4, 2]] },
            { scale: 30 },
        ]
    ) {
        assertThrows(() => clipHtml(PAGE, { ...whole, ...far }), NoClip, "where on its map", JSON.stringify(far))
    }
})

Deno.test("a path that jumps has no clip, however near the jump lands", async () => {
    // a robot that finds its place on the map two seconds into the clip: between two poses it is 85 m on, and walks
    // on from there. Or the other way round, back to its map's zero. Either way every place is nearer than a robot
    // gets in the clip's five seconds, and the path would still show how far off that place was
    const request = { start: T0 + 10, seconds: 5, camera: false }
    const there = [60, 60, 0]
    for (const [before, after] of [[[0, 0, 0], there], [there, [0, 0, 0]]]) {
        const { path } = await recording({ odom: (n) => pose(n, n < 240 ? before : after) })
        const clip = clipOf((await buildPreview(path, previewOptions(request)))!, request)
        assertEquals(clip.trajectory.length, 100)
        assert(placesOf(clip).every((place) => Math.abs(place) < 70), "a place out of the clip's reach")
        assertEquals(
            assertThrows(() => clipHtml(PAGE, clip), NoClip).message,
            "a place in those seconds lies 85 m from the pose before it, further than a robot gets in 0.05 s " +
                "(poses that jump do this): the file would say where on its map the robot was",
        )
    }
    // every step is held against the time it took: 10 m/s, and 2 m more for an estimate that jitters
    const whole = clipOf(preview(), { start: T0, seconds: 5, camera: false })
    const along = (...poses: number[][]) => ({ ...whole, trajectory: poses.map(([t, x]) => [t, x, 0, 0, 0]) })
    clipHtml(PAGE, along([0, 0], [1, 12], [1, 14], [3, 36], [5, 52]))
    for (const jumps of [along([0, 0], [1, 12.1]), along([0, 0], [1, 5], [1, 7.1]), along([0, 0], [0.1, -3.1])]) {
        assertThrows(() => clipHtml(PAGE, jumps), NoClip, "from the pose before it", JSON.stringify(jumps.trajectory))
    }
})

Deno.test("lidar without poses is in the clip: a scan in its sensor's frame as it is, a map from a point of its own", async () => {
    const request = { start: T0 + 10, seconds: 5, camera: false }
    const cut = async (clouds: StreamSpec[], asked = request) => {
        const { dir, path } = await recording({ clouds, odom: false })
        const cutPreview = await buildPreview(path, previewOptions(asked))
        return { dir, path, clip: clipOf(cutPreview!, asked) }
    }
    // a lidar in its own frame, and no tf: the sensor is at zero in every scan, so a scan's places are the clip's. Of a
    // scan that sees further, the clip holds what lies within 20 m of the sensor
    for (const holds of [(n: number) => [n], (n: number) => [n, n + 100]]) {
        const { clip } = await cut([lidar(holds, [0, 0, 0], "lidar")])
        assertEquals([clip.scans.length, clip.trajectory.length, "lidar_off_path" in clip], [50, 0, false])
        assertEquals(scanNumbers(clip, [clip.map], 0), range(100, 50, 1))
    }

    // a map's frame: two walls 50 m apart, at x = -1.9375 m and 48.0625 m on the map. Places count from a point of
    // the first scan (halfway between the walls nothing is within reach): the wall it is on is the clip
    const walls = async (at?: number[]) => (await cut([lidar(() => [-16, 384], at, "map")])).clip
    const here = await walls()
    assertEquals([here.scans.length, scanNumbers(here, [here.map], -1.9375)], [50, [-16]])
    assert(placesOf(here).every((place) => Math.abs(place) < 1), "a place off the wall")
    // and the same walls elsewhere on the map are the same clip
    assertEquals(JSON.stringify(await walls([1234, -987, 12])), JSON.stringify(here))

    // seconds that hold nothing else, and a lidar that sees nothing within 20 m of itself: no clip, and the line
    // doesn't say there was no lidar
    const far = await cut([lidar(() => [400], [0, 0, 0], "lidar")])
    assertEquals([far.clip.scans.length, far.clip.map, far.clip.lidar_off_path], [0, "", true])
    assertEquals(
        NOWHERE,
        "nothing says where the robot was, and no lidar lies within 20 m of where the clip would start",
    )
    assertEquals(assertThrows(() => clipHtml(PAGE, far.clip), NoClip).message, NOWHERE)
    const told = await shareClip(far.dir, far.path, "--at", "10", "--seconds", "5")
    assertEquals([told.code, told.said.trim()], [1, `no clip: ${NOWHERE}`])
    // with the camera's pictures those seconds are a clip of the camera
    const seen = (await cut([lidar(() => [400], [0, 0, 0], "lidar")], { ...request, camera: true })).clip
    assertEquals([seen.camera.length, "lidar_off_path" in seen], [75, false])
    clipHtml(PAGE, seen)
})

Deno.test("a lidar in a frame that tf doesn't place on the robot's path is left out, and the clip says so", async () => {
    const request = { start: T0 + 10, seconds: 5, camera: false }
    const { path } = await recording({ clouds: [lidar(undefined, [0, 0, 0], "lidar")] })
    const clip = clipOf((await buildPreview(path, previewOptions(request)))!, request)
    assertEquals([clip.scans.length, clip.map, clip.trajectory.length, clip.lidar_off_path], [0, "", 100, true])
    assertEquals(Object.fromEntries(contentLines(clip))["Lidar map"], "left out, it doesn't fit the robot's path")
    assertEquals(contentsOf(clip).lidar, "left out, it doesn't fit the robot's path")
    clipHtml(PAGE, clip)
    // the cloud's overview of the whole recording leaves those scans out as it did, and has nothing new to say
    const overview = (await buildPreview(path))!
    assertEquals([(overview.scans as unknown[]).length, overview.map, "lidar_off_path" in overview], [0, "", false])
})

/** what seconds get that leave a clip nothing to show, and why: a lidar that sees only a ceiling, pictures nothing reads */
const NOTHING_LEFT = "nothing in those seconds is left to show"
const TOO_HIGH = `${NOTHING_LEFT}: no lidar point within 20 m lies between 0.5 m under and 2 m over where the clip ` +
    "would start"
const UNREAD = `${NOTHING_LEFT}: the camera's pictures can't be read`

Deno.test("seconds that leave nothing to show have no clip, and a line that is true of them", async () => {
    type Made = NonNullable<Parameters<typeof recording>[0]>
    /** what the script says of a recording's seconds 10 to 15: why there is no clip, or what the file it wrote holds */
    const said = async (made: Made, ...args: string[]) => {
        const { dir, path } = await recording(made)
        const told = await shareClip(dir, path, "--at", "10", "--seconds", "5", ...args)
        const written = await Deno.stat(join(dir, "clip.html")).then(() => true, () => false)
        assertEquals(written, told.code === 0, "a file beside a refusal, or a clip without one")
        return told.code ? told.said.trim() : JSON.parse(told.said)
    }
    // a lidar that sees only a ceiling, 2.7 m over its sensor: a clip keeps none of it, and there is no pose and no
    // picture to show instead. The file such seconds once got said it held "only the camera"
    const ceiling: Made = { clouds: [lidar(undefined, [0, 0, 2.5], "lidar")], odom: false }
    assertEquals(await said({ ...ceiling, camera: false }), `no clip: ${TOO_HIGH}`)
    assertEquals(await said({ ...ceiling, camera: false }, "--camera"), `no clip: ${TOO_HIGH}`)
    // the line stays true of a lidar that also sees something at its own height, 50 m off: a clip keeps what is
    // within 20 m, so that isn't left either
    const beyond = {
        ...lidar(),
        blob: (n: number) => cloud([n, 400], (k) => k === 400 ? [0, 0, 0] : [0, 0, 2.5], "lidar"),
    }
    assertEquals(await said({ clouds: [beyond], odom: false, camera: false }), `no clip: ${TOO_HIGH}`)
    // with a camera in the recording the line says that its pictures are off; with them on they are the clip
    assertEquals(await said(ceiling), `no clip: ${TOO_HIGH}, and camera pictures are off`)
    const seen = await said(ceiling, "--camera")
    assertEquals([seen.cameraFrames, seen.scans, seen.poses], [75, 0, 0])
    // a camera alone whose pictures can't be read: asked for, they are what the line is about; left off, that is
    const broken: Made = { clouds: [], odom: false, camera: BROKEN_CAMERA }
    assertEquals(await said(broken, "--camera"), `no clip: ${UNREAD}`)
    assertEquals(await said(broken), `${PICTURES_OFF} (the recording is 29.9 s long)`)
})

Deno.test("camera pictures stay out unless asked for, and a cut past the end holds what there is", async () => {
    const { path } = await recording()
    const request = { start: T0 + 28, seconds: 5, camera: false }
    const cut = (await buildPreview(path, previewOptions(request)))!
    assertEquals(cut.camera, [], "the pictures were read from the recording")
    const clip = clipOf(cut, request)
    assertEquals(clip.camera, [])
    assertEquals(clip.scans.length, 20)
    assert(clip.scans.every((scan) => scan.t < 2))
    // seconds in which nothing was recorded: no clip
    assertEquals(await buildPreview(path, previewOptions({ start: T0 + 100, seconds: 5, camera: true })), null)
    assertEquals(await buildPreview(path, previewOptions({ start: T0 - 100, seconds: 5, camera: true })), null)
    // a recording of a camera alone, with the pictures off: no clip either, and the line that says so doesn't say
    // that there was no camera. With the pictures on it is a clip of the camera
    const alone = await recording({ clouds: [], odom: false })
    assertEquals(await buildPreview(alone.path, previewOptions({ ...request, start: T0 + 10 })), null)
    const off = await shareClip(alone.dir, alone.path, "--at", "10", "--seconds", "5")
    assertEquals([off.code, off.said.trim()], [1, `${PICTURES_OFF} (the recording is 29.9 s long)`])
    const on = await shareClip(alone.dir, alone.path, "--at", "10", "--seconds", "5", "--camera")
    assertEquals([on.code, JSON.parse(on.said).cameraFrames], [0, 75])
    // seconds after its end are seconds nothing was recorded in, whatever is off
    const after = await shareClip(alone.dir, alone.path, "--at", "500")
    assertEquals([after.code, after.said.trim()], [1, `${NOTHING_THERE} (the recording is 29.9 s long)`])
})

/** sensor_msgs/msg/Image as a ROS 2 bag describes it */
const ROS_IMAGE = [
    "std_msgs/Header header\nuint32 height\nuint32 width\nstring encoding\nuint8 is_bigendian\nuint32 step\nuint8[] data",
    "MSG: std_msgs/Header\nbuiltin_interfaces/Time stamp\nstring frame_id",
    "MSG: builtin_interfaces/Time\nint32 sec\nuint32 nanosec",
].join(`\n${"=".repeat(80)}\n`)

/** and one of them as CDR, from a camera that publishes its jpegs as Images: encoding "jpeg", data the picture */
function rosImage(data: Uint8Array): Uint8Array {
    const bytes = [0, 1, 0, 0] // little-endian CDR; every uint32 below starts on a multiple of four
    const uint32 = (n: number) => {
        bytes.push(...Array((4 - bytes.length % 4) % 4).fill(0), n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24)
    }
    const string = (s: string) => {
        uint32(s.length + 1)
        bytes.push(...text(s), 0)
    }
    uint32(0) // stamp.sec
    uint32(0) // stamp.nanosec
    string("camera")
    uint32(8) // height
    uint32(8) // width
    string("jpeg")
    bytes.push(0) // is_bigendian
    uint32(24) // step
    uint32(data.length)
    return new Uint8Array([...bytes, ...data])
}

Deno.test("camera pictures the Replayer shows are in the clip: lz4-framed ones, and a jpeg in a ROS 2 Image", async () => {
    const request = { start: T0 + 10, seconds: 5, camera: true }
    /** the clip's pictures, of a recording whose every camera message the Replayer's own reader shows as that jpeg */
    const pictures = async (path: string) => {
        const source = await openSource(path)
        const camera = source.streams.find((stream) => stream.kind === "image")!
        const shown = decodeImage(camera, await source.read(camera.name, 150))
        source.close()
        assertEquals([shown?.encoding, shown?.data], ["jpeg", jpeg("frame-150")])
        const clip = clipOf((await buildPreview(path, previewOptions(request)))!, request)
        return clip.camera.map((shot) => latin(unbase64(shot.jpeg)))
    }
    const plain = await pictures((await recording()).path)
    assertEquals(plain, range(150, 75, 1).map((n) => latin(cleanJpeg(jpeg(`frame-${n}`))!)))
    // a .db that stores its messages lz4-framed
    const framed = { codec: "lz4+lcm", blob: (n: number) => new Uint8Array(lz4.compress(frame(n))) }
    assertEquals(await pictures((await recording({ camera: framed })).path), plain)
    // a ROS 2 bag: the Image's encoding says what its data is
    const bag = join(await tempDir(), "kitchen run.mcap")
    await writeMcap(bag, [{
        topic: "/color_image",
        encoding: "cdr",
        schema: "sensor_msgs/msg/Image",
        schemaText: ROS_IMAGE,
        times: range(T0, 450, 1 / 15),
        data: (n) => rosImage(jpeg(`frame-${n}`)),
    }])
    assertEquals(await pictures(bag), plain)
})

Deno.test("a clip over its size cap loses pictures, then scans, never the cap", async () => {
    const { path } = await recording()
    const request = { start: T0 + 10, seconds: 5, camera: true }
    const all = (await buildPreview(path, previewOptions(request)))!
    const capped = (await buildPreview(path, { ...previewOptions(request), maxBytes: 20_000 }))!
    assert(JSON.stringify(capped).length <= 20_000)
    assert((capped.camera as unknown[]).length < (all.camera as unknown[]).length)
})

Deno.test("without options it is still the cloud's overview: thinned, unsnapped, pictures only through ffmpeg", async () => {
    const { path } = await recording()
    const whole = (await buildPreview(path))!
    assertEquals(whole.format, "dimos-spatial-preview-v2")
    assertEquals("voxel" in whole, false)
    assertEquals(whole.duration_s, 29.95)
    assertEquals((whole.scans as unknown[]).length, 24)
    assertEquals((whole.trajectory as number[][]).length, 600)
    // a point where it was measured (scan 0's first: y = 1/64 m), not moved to the centre of its voxel (0.05 m)
    const first = metres(whole as { origin: number[]; scale: number }, [
        (whole.scans as { points: string }[])[0].points,
    ])
    assert(Math.abs(first[1] - 1 / 64) <= 0.0101, `y = ${first[1]}`)
    // a recorded jpeg is never passed on as it is: thumbnails are made by ffmpeg, which can't read these fake ones
    assertEquals(whole.camera, [])
})

Deno.test("GET api/replay/{id}/clip: the file, as an attachment with no name of the recording's", async () => {
    const { dir } = await recording()
    /** the endpoint over a recordings folder, and a request for a clip of the recording in it */
    const serving = async (recordingsDir: string) => {
        const routes = shareRoutes(
            makeServices({ recordingsDir, dataDir: await tempDir(), desktopUrl: "", appName: "dim-recordings" }),
            () => Promise.resolve(PAGE),
        )
        const address = `http://app/api/replay/${encodeURIComponent("kitchen run.db")}/clip`
        return { routes, get: (query: string) => handle(new Request(address + query), routes, INFO) }
    }
    const { routes, get } = await serving(dir)
    // what it tells an agent about the lidar is the cut's own rule
    assert(routes[0].description.includes(LIDAR_HOLDS) && LIDAR_HOLDS.includes(`within ${CUT_REACH} m`))
    const file = (await get(`?start=${T0 + 10}&seconds=5`))!
    assertEquals(file.status, 200)
    assertEquals(file.headers.get("content-disposition"), `attachment; filename="${CLIP_FILE}"`)
    assert(!CLIP_FILE.includes("kitchen"))
    const html = await file.text()
    const clip = clipIn(html)
    assertEquals([clip.scans.length, clip.trajectory.length, clip.camera.length], [50, 100, 0])
    assert(!html.includes("kitchen"))
    const withCamera = clipIn(await (await get(`?start=${T0 + 10}&seconds=5&camera=1`))!.text())
    assertEquals(withCamera.camera.length, 75)
    // the same request twice is the same file
    assertEquals(await (await get(`?start=${T0 + 10}&seconds=5`))!.text(), html)
    assertEquals((await get(`?seconds=5`))!.status, 400)
    assertEquals((await get(`?start=${T0 + 10}&seconds=0`))!.status, 400)
    // the longest clip: past it a real camera no longer fits whole enough to play. The Share dialog offers up to it
    assertEquals((await get(`?start=${T0 + 5}&seconds=${CLIP_MAX_SECONDS}`))!.status, 200)
    assertEquals((await get(`?start=${T0 + 5}&seconds=${CLIP_MAX_SECONDS + 1}`))!.status, 400)
    assertEquals(Math.max(...LENGTHS), CLIP_MAX_SECONDS)
    // two seconds before the recording's end: the clip starts earlier and is whole, not 2 s and 3 s of standstill
    const late = clipIn(await (await get(`?start=${T0 + 28}&seconds=5`))!.text())
    assertEquals([late.duration_s, late.scans.length, late.trajectory.length], [5, 50, 100])
    // down to the recording's last message, the pose at 29.95 s
    assert(late.scans.at(-1)!.t > 4.9 && late.trajectory.at(-1)![0] > 4.99)
    const past = (await get(`?start=${T0 + 500}`))!
    assertEquals([past.status, (await past.json()).error], [404, NOTHING_THERE])
    // a recording of a camera alone, with the pictures off: the 404 doesn't say that there was no camera
    const alone = await serving((await recording({ clouds: [], odom: false })).dir)
    const off = (await alone.get(`?start=${T0 + 10}&seconds=5`))!
    assertEquals([off.status, (await off.json()).error], [404, PICTURES_OFF])
    assertEquals(clipIn(await (await alone.get(`?start=${T0 + 10}&seconds=5&camera=1`))!.text()).camera.length, 75)
    // one whose pictures can't be read, with the pictures on: nothing is left to show, and the 409 says why
    const broken = await serving((await recording({ clouds: [], odom: false, camera: BROKEN_CAMERA })).dir)
    const unread = (await broken.get(`?start=${T0 + 10}&seconds=5&camera=1`))!
    assertEquals([unread.status, (await unread.json()).error], [409, UNREAD])
    assertEquals(
        (await handle(new Request(`http://app/api/replay/nothing.db/clip?start=${T0}`), routes, INFO))!.status,
        404,
    )
    assertThrows(() => clipRequest("soon", 10, false))
    assertEquals(clipRequest(String(T0), undefined, "1"), { start: T0, seconds: 10, camera: true })
    // a title is in the file when asked for; "kitchen run.db" is nobody's Go2, so no model is
    const named = await (await get(`?start=${T0 + 10}&seconds=5&title=${encodeURIComponent("Rex in the kitchen")}`))!
        .text()
    assertEquals(clipIn(named).title, "Rex in the kitchen")
    assert(named.includes("<title>Rex in the kitchen · dimOS</title>") && !html.includes("Rex"))
    assert(html.includes(`id="clip-robot">null<`) && named.includes(`id="clip-robot">null<`))
    await closeAll()
})

Deno.test("a short recording gets a length of its own, and a clip never runs past the recording's end", async () => {
    // the same to the millisecond, a clip's own tick: a cut that reaches the recording's end ends one after its
    // last message, to hold it
    const near = (a: number, b: number) => Math.abs(a - b) < 0.0011
    // the dialog: whatever the recording's length, the length it opens with is one it offers (not "Choose…"), and
    // what it then asks for is what the backend cuts: the two agree on where a clip may lie
    for (const length of [0, 0.4, 3.2, 5, 7.3, 10, 12, 20, 25, 3600]) {
        const offered = lengthsFor(length)
        assert(offered.includes(lengthFor(length)), `${length} s: opens with a length it doesn't offer`)
        assert(offered.every((n) => n > 0 && n <= CLIP_MAX_SECONDS && (n <= length || !length)), `${length} s`)
        for (const seconds of offered) {
            for (const at of [-5, 0, length / 2, length - 1, length, length + 5]) {
                const start = T0 + startFor(at, length, seconds)
                const cut = clipWindow({ start, seconds, camera: false }, T0, T0 + length)!
                assert(near(cut.start, start) && near(cut.seconds, seconds), `${length} s, ${seconds} s at ${at}`)
                assert(cut.start >= T0 && (cut.start + cut.seconds <= T0 + length + 0.0011 || !length))
            }
        }
    }
    assertEquals([lengthsFor(3.2), lengthsFor(7.3), lengthsFor(12), lengthsFor(25)], [[3.2], [5, 7.3], [5, 10, 12], [
        5,
        10,
        20,
    ]])
    assertEquals([3.2, 7.3, 12, 25].map(lengthFor), [3.2, 7.3, 10, 10])

    // the backend, for whoever asks without the dialog: a clip that would run past the end starts earlier, one
    // from before the beginning starts there, one longer than the recording is all of it
    // [where it starts, how long it is], in milliseconds; the rest of what was asked for stays
    const ask = (start: number, seconds: number, length = 30) => {
        const cut = clipWindow({ start: T0 + start, seconds, camera: true, title: "t" }, T0, T0 + length)
        assertEquals(cut && [cut.camera, cut.title], cut && [true, "t"])
        return cut && [Math.round((cut.start - T0) * 1000), Math.round(cut.seconds * 1000)]
    }
    assertEquals(ask(28, 5), [25_001, 5000])
    assertEquals(ask(25, 5), [25_001, 5000])
    assertEquals(ask(-3, 5), [0, 5000])
    assertEquals(ask(12.5, 5), [12_500, 5000])
    assertEquals([ask(1, 20, 7.5), ask(0, 7.5, 7.5)], [[0, 7501], [0, 7501]])
    // a recording of one moment
    assertEquals(ask(0, 5, 0), [0, 5000])
    // seconds that don't touch the recording: no clip
    assertEquals([ask(31, 5), ask(-6, 5)], [null, null])

    // the command line does the same, and says where the clip starts
    const { dir, path } = await recording()
    const run = (...args: string[]) => shareClip(dir, path, ...args)
    const late = await run("--at", "28", "--seconds", "5")
    assertEquals(late.code, 0, late.said)
    const told = JSON.parse(late.said)
    assert(near(told.at, 24.951), `the clip starts at ${told.at} s`)
    assertEquals([told.seconds, told.scans, told.robot], [5, 50, "pointer"])
    const saved = clipIn(await Deno.readTextFile(join(dir, "clip.html")))
    assert(saved.scans.at(-1)!.t > 4.9 && saved.duration_s === 5)
    const past = await run("--at", "45")
    assert(past.code === 1 && past.said.includes("the recording is 30 s long"), past.said)
})

Deno.test("the video shows a camera picture from its own time on, for a second at most", () => {
    // a camera that starts 4 s into the clip, then misses three seconds, and stops 2.6 s before the clip ends
    const times = [4, 4.07, 4.14, 7.3, 7.37]
    assertEquals([0, 3.99, 4, 4.069, 4.07, 4.2, 5.1, 5.2, 7.29, 7.3, 8.3, 8.4, 9.9].map((t) => pictureAt(times, t)), [
        -1,
        -1,
        0,
        0,
        1,
        2,
        2,
        -1,
        -1,
        3,
        4,
        -1,
        -1,
    ])
    assertEquals([pictureAt([], 1), PICTURE_LASTS], [-1, 1])
    // every frame of the video, at its own time: the picture it shows is the last one taken by then, and it is no
    // more than a second old; a frame without one has none that young
    for (let frame = 0; frame <= 10 * VIDEO.fps; frame++) {
        const t = frame / VIDEO.fps
        const shown = pictureAt(times, t)
        const taken = times.filter((time) => time <= t)
        assert(
            shown === -1
                ? !taken.length || t - taken.at(-1)! > PICTURE_LASTS
                : shown === taken.length - 1 && t - times[shown] <= PICTURE_LASTS,
            `frame ${frame} shows picture ${shown}`,
        )
    }
    // pictures only at the clip's two ends, as a camera that drops out leaves them: a second of the first, then none
    assertEquals([0, 1, 1.1, 5, 9.9].map((t) => pictureAt([0, 10], t)), [0, 0, -1, -1, -1])
})

Deno.test("the page shows nothing before its own time: no robot before its first pose, no scan or picture from later", async () => {
    // the player without its imports of three, which seek() doesn't use (web's own check runs it the same way), on a
    // page of stand-ins that remember what was written to them
    const source = await Deno.readTextFile(new URL("../frontend/share/inspector.js", import.meta.url))
    const stub = `const found = new Map()
        const document = { addEventListener() {}, querySelectorAll: () => [], querySelector(selector) {
            if (!found.has(selector)) {
                found.set(selector, { hidden: false, textContent: "", marks: new Set(), addEventListener() {},
                    toggleAttribute(name, on) { on ? this.marks.add(name) : this.marks.delete(name) } })
            }
            return found.get(selector)
        } }`
    const module = URL.createObjectURL(
        new Blob([stub, "\n", source.replace(/^import .*;\n/gm, ""), "\nexport { found, Inspector }"], {
            type: "text/javascript",
        }),
    )
    const { found, Inspector } = await import(module)
    URL.revokeObjectURL(module)
    // a clip as a recording's first seconds give it: odometry from 2.183 s, lidar from 3.571 s, a camera from 4.158 s
    // that then misses two seconds
    const poses = range(2.183, 120, 0.065).map((t, i) => [t, i * 0.01, 0, 0, 0])
    const scans = range(3.571, 48, 0.13).map((t) => ({ t, pts: { visible: false } }))
    const camera = [4.158, 4.238, 4.318, 6.4, 6.48, 6.56].map((t) => ({ t, jpeg: "" }))
    const robot = { visible: true, position: { set() {} }, rotation: { z: 0 } }
    const stage = { dataset: {} as Record<string, string> }
    const player = Object.assign(Object.create(Inspector.prototype), {
        doc: { duration_s: 10, trajectory: poses, camera },
        scans,
        robot,
        stage,
        trail: {},
        pad: {},
        render() {},
    })
    const seen = (t: number) => {
        player.seek(t)
        const picture = found.get("#inspector-camera")
        return {
            // the robot, its odometry line, and the pose the stage says is on screen
            robot: [robot.visible, found.get("#inspector-odom").textContent !== "", stage.dataset.pose !== ""],
            scan: scans.find((scan) => scan.pts.visible)?.t ?? null,
            picture: picture.hidden ? null : Number(stage.dataset.camera),
            held: picture.marks.has("data-held"),
        }
    }
    const [none, all] = [[false, false, false], [true, true, true]]
    const nothing = { robot: none, scan: null, picture: null, held: false }
    assertEquals(seen(0), nothing)
    assertEquals(seen(2.07), nothing)
    // "this moment" reaches a tenth of a second: the nearest sample halves the lag, but only that far ahead
    assertEquals(seen(2.09), { ...nothing, robot: all })
    assertEquals(seen(3.46), { ...nothing, robot: all })
    assertEquals(seen(3.48).scan, 3.571)
    assertEquals(seen(4.05).picture, null)
    // between two pictures, the nearer one
    assertEquals([4.06, 4.17, 4.2].map((t) => seen(t).picture), [4.158, 4.158, 4.238])
    // while the camera misses its two seconds the last picture stays, marked as held, and the next one waits its turn
    assertEquals([seen(5.3), seen(6.29)].map((now) => [now.picture, now.held]), [[4.318, true], [4.318, true]])
    assertEquals([seen(6.31)].map((now) => [now.picture, now.held]), [[6.4, false]])
    for (let frame = 0; frame <= 600; frame++) {
        const t = frame / 60
        const now = seen(t)
        assertEquals(now.robot, t >= 2.083 ? all : none, `the robot at ${t}`)
        assert(now.scan === null ? t < 3.471 + 1e-9 : now.scan <= t + 0.1 + 1e-9, `the scan at ${t} is from later`)
        assert(
            now.picture === null ? t < 4.058 + 1e-9 : now.picture <= t + 0.1 + 1e-9,
            `the picture at ${t} is from later`,
        )
    }
    // a preview without poses: no robot at any moment
    player.doc = { duration_s: 10, trajectory: [], camera }
    assertEquals([seen(0).robot, seen(5).robot], [none, none])
})

Deno.test("a clip is light or dark with the viewer's system, or as the frame it is shown in asks", async () => {
    const read = (file: string) => Deno.readTextFile(new URL(`../frontend/share/${file}`, import.meta.url))
    const [page, css] = await Promise.all(["player.html", "player.css"].map(read))
    // the page's first script turns its frame's name (dimos-clip-dark or -light: the Share dialog's preview), a # on
    // the file's address or the system's setting into html[data-look], and the stylesheet's colours hang on that
    // attribute alone, so the system can't overrule what was asked for
    assert(page.includes("/^dimos-clip-(dark|light)$/.exec(window.name)"), "the page doesn't read the frame's name")
    assert(page.includes("/^#(dark|light)$/.exec(location.hash)"), "the page doesn't read the look on its address")
    assert(page.includes('matchMedia("(prefers-color-scheme: light)")'), "the page doesn't follow the system")
    assert(page.indexOf("dataset.look") < page.indexOf("<style>"), "the look is set after the page is styled")
    assert(css.includes(':root[data-look="light"] {'), "the stylesheet has no light look")
    assert(!css.includes("prefers-color-scheme"), "the stylesheet follows the system by itself")
})

Deno.test("the clip page has every element the player looks for, and the player is web's file", async () => {
    const at = (file: string) => new URL(`../frontend/share/${file}`, import.meta.url)
    const player = await Deno.readTextFile(at("inspector.js"))
    const page = await Deno.readTextFile(at("player.html"))
    // every "#some-id" the player mentions, but the console's own trim controls: it leaves those alone on a page
    // without #inspector-trim
    const wanted = new Set(
        [...player.matchAll(/"#([a-z]+(?:-[a-z]+)+)[" ]/g)].map((m) => m[1]).filter((id) => !/(^|-)trim(-|$)/.test(id)),
    )
    assert(wanted.size >= 12, "the player's selectors weren't found: has the way it finds its elements changed?")
    // the page's own script makes the <video> (a browser that runs no scripts would draw controls for one in the page)
    const made = await Deno.readTextFile(at("player.js"))
    assert(made.includes(`id: "inspector-video"`) && !page.includes("<video"))
    for (const id of wanted) {
        assert(
            page.includes(`id="${id}"`) || made.includes(`id: "${id}"`),
            `player.html has no #${id}, which inspector.js uses`,
        )
    }
    for (const view of ["orbit", "top"]) {
        assert(page.includes(`data-view="${view}"`), `player.html has no ${view} view button`)
    }
    assert(/<main id="recording-dialog"[^>]*>[\s\S]*class="point-stage"/.test(page))
    assert(page.includes(`<script type="application/json" id="clip-data">`))
    // what clipHtml fills, and what shows where no script runs: nothing of the player, only the still
    for (
        const place of [
            `<script type="application/json" id="clip-robot">`,
            `<h1 id="clip-still-title" hidden></h1>`,
            `<p id="clip-still-line">`,
            `<span id="clip-note" class="clip-note" hidden></span>`,
        ]
    ) {
        assert(page.includes(place), `player.html has no ${place}`)
    }
    // the page says what the lidar holds as it is, and that lidar was left out when it was
    assert(unwrapped(page).includes(LIDAR_HOLDS), "the page doesn't say what the lidar holds")
    assert(made.includes('$("#clip-note").textContent = note && `Lidar ${note}.`'))
    assertEquals([{ lidar_off_path: true }, {}].map(lidarNote), ["left out, it doesn't fit the robot's path", ""])
    assert(
        /<img id="clip-still-picture" alt="[^"]+" \/>/.test(page),
        "the still picture has a source before it has a clip",
    )
    const css = await Deno.readTextFile(at("player.css"))
    assert(
        css.includes("html:not([data-look]) .clip,\nhtml[data-still] .clip {\n    display: none;") &&
            css.includes(".clip-still {\n    display: none;"),
    )
    // the same still, with why, where scripts run but the player can't draw (no WebGL): the player says that it
    // failed, and the page answers with html[data-still]
    assert(player.includes(`new CustomEvent("dimos:inspect-failed", { detail: error })`))
    assert(made.includes(`addEventListener("dimos:inspect-failed"`) && made.includes("dataset.still"))
    assert(css.includes("html:not([data-look]) .clip-still,\nhtml[data-still] .clip-still {"))
    // a camera picture from over a second ago goes, by the rule the video has: the player says which picture it is
    // showing and for which moment, the page's script marks the stage, and the stylesheet takes the picture away
    assert(player.includes("Object.assign(this.stage.dataset, { t: this.t.toFixed(3), scan: scan ? scan.t : "))
    assert(made.includes(`"camera-gone", Boolean(camera) && Number(t) - Number(camera) > PICTURE_LASTS)`))
    assert(css.includes(".camera-gone .inspector-camera {\n    display: none;"))
    // frontend/share/inspector.js is web's apps/console/static/inspector.js, byte for byte: a change belongs there
    // first, then here with this hash
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(player))
    assertEquals(
        [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join(""),
        "668dbd8bb4f1e05606a6ee70c7b9f999818b55b3ddaacf23d703176e828e222a",
    )
})

Deno.test("the Share dialog shows the file itself, in the app's look", async () => {
    const dialog = await Deno.readTextFile(new URL("../frontend/src/share/share_clip.tsx", import.meta.url))
    // the frame's name is how the page learns the app's look, which the system's setting needn't match
    assert(dialog.includes("name={`dimos-clip-${look}`}"), "the dialog doesn't say its look")
    // the preview is the file's own text, as the frame's srcdoc: inside Desktop a blob: frame is blocked (its pages'
    // frame-src * covers web addresses only), and the dialog would show nothing
    assert(dialog.includes("srcDoc={file.html}"), "the preview isn't the file's text")
    assert(!/<iframe[^>]*\ssrc=/.test(dialog), "the preview frames an address")
    // under its list of what the file holds it says what the lidar holds, as it is; so does the README
    const readme = await Deno.readTextFile(new URL("../README.md", import.meta.url))
    assert(unwrapped(dialog).includes(LIDAR_HOLDS) && unwrapped(readme).includes(LIDAR_HOLDS))
    // and a long line of that list (why the lidar was left out) is shown whole, on a second line, not cut short
    const css = await Deno.readTextFile(new URL("../frontend/src/share/share_clip.css", import.meta.url))
    const row = css.match(/\.sc-contents dd \{[^}]*\}/)?.[0] ?? ""
    assert(row.includes("overflow-wrap: anywhere") && !/nowrap|ellipsis/.test(row), "the list cuts a long value short")
})
