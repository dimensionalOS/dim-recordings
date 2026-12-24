import { assert, assertEquals } from "@std/assert"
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
