import { assert, assertEquals } from "@std/assert"
import { detectionBoxes } from "../frontend/src/replay/detections.ts"
import { messageOffset, messageText } from "../frontend/src/replay/message.ts"

Deno.test("re-inspecting a message at its exact time includes it without reaching the next nanosecond", () => {
    const start = 0.2
    const time = 0.9
    const query = start + messageOffset(time, start)
    assert(query >= time && query < time + 1e-9)
})

Deno.test("message text skips the replay endpoint's byte count and keeps looking for text", () => {
    assertEquals(messageText({ data: "<640 bytes>", message: "Stopped" }), "Stopped")
    assertEquals(messageText({ data: "<640 bytes>" }), undefined)
})

Deno.test("2D detections retain duplicate labels and original indices, never infer rotated or malformed boxes", () => {
    const header = { stamp: { sec: 1780000000, nsec: 123456789 }, frame_id: "camera_optical" }
    const box = {
        header: { ...header, frame_id: "camera_link" },
        results: [{ hypothesis: { class_id: "person", score: 0.9 } }],
        results_length: 1,
        bbox: { center: { position: { x: 30, y: 20 }, theta: 0 }, size_x: 20, size_y: 10 },
    }
    const { bbox } = box
    const detections = [
        box,
        { ...box, bbox: { ...bbox, center: { ...bbox.center, theta: 0.1 } } },
        { ...box, bbox: { ...bbox, center: { position: { x: 70, y: 20 }, theta: 0 } } },
        { ...box, results_length: 2 },
        { ...box, header: { stamp: { sec: 1780000000, nsec: 123456788 } } },
        { ...box, bbox: { ...bbox, size_y: NaN } },
        { ...box, bbox: { center: { position: { x: 0.5, y: 0.5 }, theta: 0 }, size_x: 1, size_y: 1 } },
    ]
    const array = { header, detections, detections_length: detections.length }
    const type = "vision_msgs.Detection2DArray"
    const parsed = detectionBoxes(type, array)
    assertEquals(parsed?.boxes, [
        { id: 1, label: "person", x: 20, y: 15, width: 20, height: 10 },
        { id: 3, label: "person", x: 60, y: 15, width: 20, height: 10 },
    ])
    assertEquals(detectionBoxes(type, { ...array, detections_length: 1 })?.boxes, [])
    assertEquals(detectionBoxes("custom.Detection2DArray", array), null)
    const single = { ...box, header: { stamp: { sec: 1780000000, nanosec: 123456789 } } }
    assertEquals(detectionBoxes("vision_msgs.Detection2D", single)?.boxes, parsed?.boxes.slice(0, 1))
    assertEquals(detectionBoxes(type, { ...array, header: { stamp: { sec: 0, nsec: 1 } } })?.stamp, undefined)
})
