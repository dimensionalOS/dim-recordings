import { Alert, Button, Modal, Spinner, Text } from "dimos-react"
import type { StreamMessage } from "./api.ts"
import { messageText } from "./message.ts"
import type { ReplaySource, StreamInfo } from "./source.ts"

export type MessageInspection = {
    stream: StreamInfo
    time: number
    offset: number
    result?: StreamMessage | Error
}

function preview(text: string, limit: number) {
    return text.length > limit ? text.slice(0, limit) + "…" : text
}

function MessageBody({ message }: { message: unknown }) {
    if (message == null) {
        return <Alert tone="warn">This message is null or couldn’t be decoded.</Alert>
    }
    const text = messageText(message)
    const summary = text && preview(text, 280)
    return (
        <>
            {summary && <Text data-testid="message-inspect-summary">{summary}</Text>}
            {message !== summary && (
                <Text
                    as="pre"
                    mono
                    small
                    className="rp-message-fields"
                    data-testid="message-inspect-detail"
                    aria-label="Decoded message preview"
                    tabIndex={0}
                >
                    {preview(JSON.stringify(message, null, 2), 16_000)}
                </Text>
            )}
        </>
    )
}

export function MessageDialog({ inspection, source, onClose }: {
    inspection: MessageInspection
    source: ReplaySource
    onClose: () => void
}) {
    const { stream, time, offset, result } = inspection
    let content
    let jump
    let timing
    if (result === undefined) {
        content = (
            <Text role="status">
                <Spinner size={14} /> Loading message…
            </Text>
        )
    } else if (result instanceof Error) {
        content = <Alert tone="danger" title="Couldn’t load message">{preview(result.message, 280)}</Alert>
    } else if (result?.stream !== stream.name || !("message" in result)) {
        content = <Alert tone="danger">Unexpected message response.</Alert>
    } else if ("note" in result) {
        content = <Alert>No indexed message at or before this time.</Alert>
    } else if (
        !Number.isFinite(result.offset) || result.offset < 0 || !Number.isFinite(result.time) || result.time > time
    ) {
        content = <Alert tone="danger">Unexpected message time.</Alert>
    } else {
        const earlier = time - result.time
        timing = ` · Latest indexed message at or before the playhead · ${result.offset.toFixed(3)} s`
        if (earlier > 0) {
            timing += earlier < 0.001 ? " (less than 1 ms earlier)" : ` (${earlier.toFixed(3)} s earlier)`
            jump = (
                <Button
                    variant="primary"
                    data-testid="message-inspect-jump"
                    onClick={() => {
                        source.pause()
                        source.seekTo(result.time)
                        onClose()
                    }}
                >
                    Jump to message
                </Button>
            )
        }
        content = <MessageBody message={result.message} />
    }

    return (
        <Modal
            open
            title="Inspect message"
            className="rp-message"
            data-testid="message-inspect-modal"
            onClose={onClose}
            footer={jump}
        >
            <div>
                <Text mono>{stream.name}</Text> <Text small muted>{stream.type}</Text>
            </div>
            <Text small muted data-testid="message-inspect-time">
                Playhead {offset.toFixed(3)} s{timing}
            </Text>
            <Text small muted>The index may skip samples in large recordings.</Text>
            {content}
        </Modal>
    )
}
