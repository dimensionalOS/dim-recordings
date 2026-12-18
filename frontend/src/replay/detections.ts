// Decode only the native vision_msgs fields in /message. No inference from a topic name, frame_id or free text.
export type Box = { id: number; label: string; x: number; y: number; width: number; height: number }

function fields(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? value as Record<string, unknown> : {}
}

function captureTime(header: unknown) {
    const stamp = fields(fields(header).stamp)
    const sec = stamp.sec
    const ns = "nsec" in stamp ? stamp.nsec : stamp.nanosec
    if (
        typeof sec !== "number" || !Number.isInteger(sec) || sec <= 0 || sec > 0x7fffffff ||
        typeof ns !== "number" || !Number.isInteger(ns) || ns < 0 || ns >= 1e9 ||
        ("nsec" in stamp && "nanosec" in stamp)
    ) return
    return `${sec}.${String(ns).padStart(9, "0")}`
}

// LCM has explicit lengths, ROS 2 doesn't. /message shortens arrays over 32 entries.
function items(list: unknown, length: unknown): unknown[] {
    return Array.isArray(list) && list.length <= 32 && (length === undefined || length === list.length) ? list : []
}

export function detectionBoxes(type: string, message: unknown) {
    if (type !== "vision_msgs.Detection2DArray" && type !== "vision_msgs.Detection2D") return null
    const object = fields(message)
    const stamp = captureTime(object.header)
    const detections = type === "vision_msgs.Detection2D"
        ? [object]
        : items(object.detections, object.detections_length)
    const boxes: Box[] = []
    for (const [index, value] of detections.entries()) {
        const detection = fields(value)
        if (!stamp || captureTime(detection.header) !== stamp) continue
        const results = items(detection.results, detection.results_length)
        const { class_id, score } = fields(fields(results[0]).hypothesis)
        if (
            results.length !== 1 || typeof class_id !== "string" || !class_id.trim() ||
            !finite(score) || score < 0 || score > 1
        ) continue
        const { center, size_x: width, size_y: height } = fields(detection.bbox)
        const { position, theta } = fields(center)
        const { x, y } = fields(position)
        if (
            theta !== 0 || !finite(x) || !finite(y) || !finite(width) || !finite(height) ||
            width < 1 || height < 1 || x < width / 2 || y < height / 2 ||
            Math.max(x, y, width, height) <= 1 // indistinguishable from normalized coordinates
        ) continue
        boxes.push({ id: index + 1, label: class_id.trim(), x: x - width / 2, y: y - height / 2, width, height })
    }
    return { stamp, boxes }
}

function finite(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value)
}
