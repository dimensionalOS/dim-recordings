// Fixed sample data for theme-test.html: every backend answer the views ask for, made up and the same on every load.
import type {
    DrivesResponse,
    Inspection,
    Job,
    ListResponse,
    OpenTarget,
    Recording,
    StreamInfo as InspectStream,
    Tray,
} from "../api.ts"
import type { Overview, Timeline } from "../replay/api.ts"

/** the page's frozen "now" (2026-06-18 15:00 UTC) and the recordings' start (three days earlier) */
export const NOW = 1781794800
const T0 = NOW - 3 * 86400

const opens: OpenTarget[] = [
    { target: "replayer", label: "Replayer", ok: true, reason: "" },
    { target: "map-editor", label: "Map Editor", ok: false, reason: "install the Map Builder app to open it there" },
    { target: "rerun", label: "Rerun", ok: true, reason: "" },
    { target: "foxglove", label: "Foxglove", ok: true, reason: "" },
]
const conversions: Recording["conversions"] = [
    { to: "db", ok: true, reason: "" },
    { to: "rrd", ok: true, reason: "" },
]

/** an odometry route (a loop around an office), fitted into [0, 1] */
export const ROUTE: [number, number][] = Array.from({ length: 120 }, (_, i) => {
    const a = (i / 119) * Math.PI * 2
    return [0.5 + 0.42 * Math.cos(a) + 0.04 * Math.sin(3 * a), 0.5 + 0.3 * Math.sin(a) + 0.05 * Math.cos(5 * a)]
})

function recording(over: Partial<Recording> & { id: string }): Recording {
    return {
        name: over.id.split("/").pop()!,
        format: "mcap",
        size: 1_675_331_311,
        modified: T0 + 160,
        path: `/home/robot/.dimos/recordings/${over.id}`,
        symlink: false,
        rrds: [],
        recorded: T0,
        recordedFrom: "messages",
        duration: 152.4,
        summary: "2 cameras · point cloud · odometry · IMU · tf · 6 other",
        note: "",
        messages: 123_617,
        warnings: 0,
        inspected: true,
        error: null,
        thumbnail: { state: "ready", frames: 1, width: 160, height: 90, stream: "front_camera" },
        opens,
        conversions,
        uploaded: null,
        ...over,
    }
}

export const RECORDINGS: Recording[] = [
    recording({
        id: "office_loop_2026-06-15.mcap",
        note: "Loop around the office, lights on. Lidar dropped out near the kitchen.",
        warnings: 3,
        uploaded: {
            path: "/home/robot/.dimos/recordings/office_loop_2026-06-15.mcap",
            uploadId: "u-office",
            link: "https://example.invalid/recording",
            changed: false,
            changedBy: "summary",
            changes: [],
            bytesChanged: false,
            uploadedAt: T0 + 3600,
            name: "office_loop_2026-06-15.mcap",
            nextName: "office_loop_2026-06-15.v2.mcap",
        },
    }),
    recording({
        id: "warehouse_mapping.db",
        format: "db",
        size: 412_330_112,
        recorded: T0 - 5400,
        modified: T0 - 5000,
        duration: 431.2,
        summary: "point cloud · odometry · tf · 3 other",
        thumbnail: { state: "path", stream: "odom", points: ROUTE, width: 38.5, height: 21.2, length: 142 },
        rrds: [{
            id: "warehouse_mapping.rrd",
            name: "warehouse_mapping.rrd",
            format: "rrd",
            size: 98_221_440,
            modified: T0 - 4000,
            path: "/home/robot/.dimos/recordings/warehouse_mapping.rrd",
            symlink: false,
            opens: [{ target: "rerun", label: "Rerun", ok: true, reason: "" }],
        }],
    }),
    recording({
        id: "go2/stairs_test.mcap",
        size: 88_120_004,
        recorded: T0 - 9000,
        modified: T0 - 8900,
        duration: 41.8,
        inspected: false,
        warnings: null,
        messages: null,
        summary: null,
        thumbnail: { state: "pending" },
    }),
    recording({
        id: "arm_pick_place.mcap",
        size: 2_960_112_640,
        recorded: T0 - 40 * 86400,
        modified: T0 - 40 * 86400 + 600,
        duration: 1342.5,
        warnings: 1,
        summary: "3 cameras · joint states · tf · 4 other",
        uploaded: {
            path: "/home/robot/.dimos/recordings/arm_pick_place.mcap",
            uploadId: "u-arm",
            link: null,
            changed: true,
            changedBy: "summary",
            changes: ["tf: 10 → 12 messages"],
            bytesChanged: true,
            uploadedAt: T0 - 39 * 86400,
            name: "arm_pick_place.mcap",
            nextName: "arm_pick_place.v2.mcap",
        },
    }),
    recording({
        id: "truncated_run.db",
        format: "db",
        size: 1_048_576,
        recorded: T0 - 42 * 86400,
        modified: T0 - 42 * 86400,
        duration: null,
        messages: null,
        warnings: null,
        summary: null,
        error: "file is not a database (it may still be recording)",
        thumbnail: { state: "none", reason: "no camera or odometry stream" },
    }),
]

export const LIST: ListResponse = {
    dir: "/home/robot/.dimos/recordings",
    extraDirs: [],
    sort: "date",
    order: "desc",
    sections: [
        { label: "This week", recordings: RECORDINGS.slice(0, 3) },
        { label: "May", recordings: RECORDINGS.slice(3) },
    ],
    tools: { dtk: true, ffmpeg: true, rerun: true, foxglove: true, apps: ["dim-rerun"] },
    thumbnails: { working: null },
}

const START = T0
const END = T0 + 152.4

function stream(name: string, type: string, kind: Overview["streams"][number]["kind"], count: number, late = 0) {
    return { name, type, kind, encoding: "lcm", count, start: START + late, end: END }
}

export const OVERVIEW: Overview = {
    id: RECORDINGS[0].id,
    name: RECORDINGS[0].name,
    format: "mcap",
    size: RECORDINGS[0].size,
    editable: true,
    start: START,
    end: END,
    streams: [
        stream("cmd_vel", "geometry_msgs.Twist", "other", 13173, 19.6),
        stream("front_camera", "sensor_msgs.Image", "image", 2805),
        stream("front_camera_info", "sensor_msgs.CameraInfo", "info", 152),
        stream("imu", "sensor_msgs.Imu", "other", 30307),
        stream("lidar", "sensor_msgs.PointCloud2", "cloud", 1506),
        stream("odom", "geometry_msgs.PoseStamped", "pose", 1507),
        stream("tf", "tf2_msgs.TFMessage", "tf", 5957),
    ],
    thumbnails: {},
}

/** per-bin counts: steady, with a dip where the lidar dropped out */
function counts(name: string, count: number, bins: number, late = 0): number[] {
    return Array.from({ length: bins }, (_, i) => {
        const at = i / bins
        if (at < late) {
            return 0
        }
        if (name === "lidar" && at > 0.55 && at < 0.62) {
            return 0
        }
        return Math.round((count / bins) * (1 + 0.08 * Math.sin(i * 1.7 + name.length)))
    })
}

export function timeline(bins: number): Timeline {
    return {
        start: START,
        end: END,
        bins,
        streams: OVERVIEW.streams.map((s) => ({
            name: s.name,
            kind: s.kind,
            count: s.count,
            counts: counts(s.name, s.count, bins, ((s.start ?? START) - START) / (END - START)),
        })),
    }
}

const inspectStream = (s: Overview["streams"][number]): InspectStream => {
    const duration = (s.end ?? END) - (s.start ?? START)
    const hz = s.count / duration
    return {
        name: s.name,
        type: s.type,
        encoding: "lcm",
        hasSchema: true,
        count: s.count,
        start: s.start,
        end: s.end,
        duration,
        hz,
        p99Gap: 1.6 / hz,
        p99Ratio: 1.6,
        maxGap: s.name === "lidar" ? 10.4 : 2.4 / hz,
        gapRatio: s.name === "lidar" ? 10.4 * hz : 2.4,
    }
}

export const INSPECTION: Inspection = {
    format: "mcap",
    start: START,
    end: END,
    duration: END - START,
    messages: 123_617,
    streams: OVERVIEW.streams.map(inspectStream),
    tf: {
        source: "tf",
        coverage: "16 windows of 1 s, every 10 s",
        messages: 615,
        edges: [
            { parent: "world", child: "odom", count: 1, first: START, last: START, hz: 0, static: true },
            { parent: "odom", child: "base_link", count: 300, first: START, last: END, hz: 19.7, static: false },
            { parent: "base_link", child: "lidar_link", count: 1, first: START, last: START, hz: 0, static: true },
            { parent: "base_link", child: "camera_link", count: 1, first: START, last: START, hz: 0, static: true },
            { parent: "map", child: "odom", count: 12, first: START + 30, last: END, hz: 0.1, static: false },
        ],
        roots: ["world", "map"],
        conflicts: [{ frame: "odom", parents: [{ parent: "world", count: 1 }, { parent: "map", count: 12 }] }],
    },
    warnings: [
        {
            kind: "gap",
            message: "lidar: a 10.4 s gap",
            detail: "no messages from +1:24 to +1:34 (10.4 s, 157× its usual spacing)",
            stream: "lidar",
            at: 84,
        },
        {
            kind: "starts late",
            message: "cmd_vel: starts 19.6 s in",
            detail: "first message at +0:20 of 2:32",
            stream: "cmd_vel",
            at: 19.6,
        },
        {
            kind: "tf conflict",
            message: "TF: odom has two parents",
            detail: "world (1 message) and map (12 messages)",
            frame: "odom",
        },
    ],
    summary: RECORDINGS[0].summary!,
}

/** the route the 3D view and the Inspector's path preview draw: [t, x, y, z] in metres */
export const PATH: [number, number, number, number][] = ROUTE.map(([x, y], i) => [
    START + (i / 119) * (END - START),
    (x - 0.5) * 16,
    (y - 0.5) * 9,
    0,
])

export const JOBS: Job[] = [{
    id: "job-1",
    recording: RECORDINGS[3].id,
    from: "mcap",
    to: "db",
    state: "running",
    progress: 0.42,
    phase: "converting to .db",
    result: null,
    error: null,
}]

export const TRAY: Tray = {
    waitingForLogin: false,
    account: { loggedIn: true, email: "robot@example.com" },
    uploads: [
        {
            id: "u1",
            path: "/home/robot/.dimos/recordings/office_loop_2026-06-15.mcap",
            name: "office_loop_2026-06-15.mcap",
            size: 1_675_331_311,
            state: "uploading",
            phase: "upload",
            bytesDone: 702_000_000,
            bytesTotal: 1_675_331_311,
            rateBps: 18_400_000,
            etaSeconds: 53,
            error: null,
            errorCode: null,
            notice: null,
            link: null,
        },
        {
            id: "u2",
            path: "/home/robot/.dimos/recordings/warehouse_mapping.db",
            name: "warehouse_mapping.db",
            size: 412_330_112,
            state: "done",
            phase: null,
            bytesDone: 412_330_112,
            bytesTotal: 412_330_112,
            rateBps: null,
            etaSeconds: null,
            error: null,
            errorCode: null,
            notice: null,
            link: "https://example.invalid/recording",
        },
        {
            id: "u3",
            path: "/home/robot/.dimos/recordings/arm_pick_place.mcap",
            name: "arm_pick_place.mcap",
            size: 2_960_112_640,
            state: "failed",
            phase: null,
            bytesDone: 120_000_000,
            bytesTotal: 2_960_112_640,
            rateBps: null,
            etaSeconds: null,
            error: "the connection dropped",
            errorCode: "network",
            notice: null,
            link: null,
        },
    ],
}

export const DRIVES: DrivesResponse = {
    drives: [{
        mount: "/Volumes/ROBOT_SD",
        name: "ROBOT_SD",
        key: "robot-sd",
        free: 21_474_836_480,
        total: 63_999_836_160,
        state: "ready",
        problem: null,
        files: [
            {
                path: "/Volumes/ROBOT_SD/recordings/field_day_1.mcap",
                relative: "recordings/field_day_1.mcap",
                drive: "robot-sd",
                name: "field_day_1.mcap",
                format: "mcap",
                size: 3_221_225_472,
                modified: T0 - 86400,
                thumbnail: { state: "ready", frames: 1, width: 160, height: 90, stream: "front_camera" },
            },
            {
                path: "/Volumes/ROBOT_SD/recordings/field_day_2.db",
                relative: "recordings/field_day_2.db",
                drive: "robot-sd",
                name: "field_day_2.db",
                format: "db",
                size: 805_306_368,
                modified: T0 - 80000,
                thumbnail: { state: "path", stream: "odom", points: ROUTE, width: 22, height: 14, length: 61 },
            },
        ],
    }],
    destination: { dir: "/home/robot/.dimos/recordings", free: 246_626_799_616, total: 3_996_276_899_840 },
    transfers: [{
        id: "t1",
        source: "/Volumes/ROBOT_SD/recordings/field_day_0.mcap",
        name: "field_day_0.mcap",
        mode: "copy",
        state: "running",
        done: 1_288_490_188,
        total: 3_221_225_472,
        result: null,
        error: null,
    }],
}
