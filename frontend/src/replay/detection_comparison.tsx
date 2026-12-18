import { useEffect, useState } from "react"
import { Button, Select, Text } from "dimos-react"
import { type Overview, replayApi } from "./api.ts"
import type { Box } from "./detections.ts"
import { messageOffset } from "./message.ts"
import { isDepthStream } from "./source.ts"

type Frame = { src: string; rounded: boolean; width: number; height: number }

export function DetectionComparison({ overview, stream, time, stamp, boxes }: {
    overview: Overview
    stream: string
    time: number
    stamp?: string
    boxes: Box[]
}) {
    const [selected, select] = useState<number>()
    const [camera, setCamera] = useState<string>()
    const [frame, setFrame] = useState<Frame | null>()
    const failed = frame === null
    const { id, start, streams } = overview
    useEffect(() => {
        if (!camera || failed) return
        // Preserve folder parameters and replace the preview's rounded offset.
        const url = new URL(replayApi.frameUrl(id, camera, 0), document.baseURI)
        url.searchParams.set("t", String(messageOffset(time, start)))
        url.searchParams.set("detection", stream)
        const controller = new AbortController()
        const { signal } = controller
        let src: string | undefined
        fetch(url, { signal, cache: "no-store", mode: "same-origin", redirect: "error", referrerPolicy: "no-referrer" })
            .then(async (response) => {
                const h = response.headers
                const capture = h.get("x-capture-time")
                if (
                    !response.ok || !capture || h.get("x-detection-stamp") !== stamp ||
                    h.get("x-detection-time") !== String(time) ||
                    !["image/jpeg", "image/png"].includes(h.get("content-type") ?? "")
                ) {
                    throw new Error("No matching still")
                }
                const blob = await response.blob()
                if (signal.aborted) return
                src = URL.createObjectURL(blob)
                setFrame({ src, rounded: capture !== stamp, width: 0, height: 0 })
            }).catch(() => {
                if (!signal.aborted) setFrame(null)
            })
        return () => {
            controller.abort()
            if (src) URL.revokeObjectURL(src)
        }
    }, [id, camera, time, start, stream, stamp, failed])

    if (!stamp) return <Text>Comparison unavailable. Missing or invalid capture time.</Text>
    if (!boxes.length) return <Text>No supported labeled boxes in this message.</Text>
    const cameras = streams.filter((s) =>
        s.kind === "image" && s.count > 0 && s.name.trim() && !isDepthStream(s.name) &&
        (s.type === "sensor_msgs.Image" || s.type === "sensor_msgs.CompressedImage") &&
        ["lcm", "lz4+lcm", "jpeg", "png", "cdr"].includes(s.encoding) &&
        !streams.some((other) => other !== s && other.name === s.name)
    )
    if (!cameras.length) return <Text>Comparison unavailable. No supported still cameras.</Text>
    const visible = frame ? boxes.filter((b) => b.x + b.width <= frame.width && b.y + b.height <= frame.height) : []
    let status = "Matching times alone can’t identify the detector’s camera."
    if (failed) status = "Comparison unavailable. No verified match for this camera."
    else if (camera && !frame?.width) status = "Checking frame…"
    else if (frame && !visible.length) status = "Comparison unavailable. No boxes fit this frame."
    else if (frame && selected && !visible.some((b) => b.id === selected)) status = "Selected box outside this frame."
    else if (frame) {
        status = frame.rounded ? "Capture time matches after rounding" : "Capture time matches"
        status += " · Camera chosen by you"
    }
    const choose = (name: string) => {
        setFrame(undefined)
        setCamera(name)
    }
    return (
        <>
            <div className="rec-row-flex rp-labels" role="group" aria-label="Detection labels">
                {boxes.map(({ id, label }) => (
                    <Button
                        key={id}
                        size="sm"
                        pressed={selected === id}
                        onClick={() => select(id)}
                    >
                        #{id} · {label}
                    </Button>
                ))}
            </div>
            <label className="rec-row-flex">
                Compare with camera
                <Select
                    className="rec-grow"
                    value={camera}
                    options={cameras.map((s) => s.name)}
                    placeholder="Choose a camera…"
                    onChange={choose}
                />
            </label>
            <Text small role="status">{status}</Text>
            {frame && (
                <div
                    className="rp-still"
                    hidden={!visible.length}
                    style={{ maxWidth: frame.height ? `${48 * frame.width / frame.height}vh` : undefined }}
                >
                    <img
                        src={frame.src}
                        alt={`Recorded still from ${camera}`}
                        onError={() => setFrame(null)}
                        onLoad={({ currentTarget: img }) =>
                            setFrame({ ...frame, width: img.naturalWidth, height: img.naturalHeight })}
                    />
                    {visible.map(({ id, label, x, y, width, height }) => (
                        <button
                            key={id}
                            type="button"
                            aria-label={`Box #${id} · ${label}`}
                            aria-pressed={id === selected}
                            onClick={() => select(id)}
                            style={{
                                left: `${100 * x / frame.width}%`,
                                top: `${100 * y / frame.height}%`,
                                width: `${100 * width / frame.width}%`,
                                height: `${100 * height / frame.height}%`,
                            }}
                        />
                    ))}
                </div>
            )}
        </>
    )
}
