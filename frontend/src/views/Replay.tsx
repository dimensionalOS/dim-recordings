// The Replayer (`#/replay/<id>`): dimos-react's 3D view (the Controller's: follow camera, TF frames, point clouds with
// their look, poses with their whole route, paths) and camera panels, playing a recording from the backend's playback
// socket (replay/source.ts, the data source every layer reads through), with the playback bar docked at the bottom.
// Nothing is loaded up front: the page asks for what the playhead needs.
import { type CSSProperties, type ReactNode, useEffect, useMemo, useState } from "react"
import {
    Badge,
    Button,
    copyText,
    EmptyState,
    ErrorBoundary,
    Icon,
    IconButton,
    PlaybackBar,
    Spinner,
    Text,
    toast,
    TopBar,
    useBackendEvents,
    useBackendState,
    useMobile,
    usePrompt,
} from "dimos-react"
import {
    FrameHighlight,
    layerTypeFor,
    RobotModel,
    Scene3D,
    SceneControls,
    SceneStats,
    TfFeed,
    TfFootnote,
    TfTree,
    TopicLayers,
    useLayerManager,
    useTfIssues,
} from "dimos-react/three"
import { useStore } from "../replay/store.ts"
import { DataSourceProvider } from "dimos-react"
import { go, replayHash } from "../App.tsx"
import { usePersistentState } from "../typed.ts"
import { bytes, type Inspection, type Recording } from "../api.ts"
import { clock, type Overview, replayApi } from "../replay/api.ts"
import { type Playhead, ReplaySource } from "../replay/source.ts"
import { useStreamLanes } from "../replay/lanes.tsx"
import { CameraPanels, type CameraState } from "../replay/cameras.tsx"
import { SidePanel, type SideTab, SideTabs } from "../replay/side.tsx"
import { DEFAULT_SETTINGS, type ReplaySettings, type RobotChoice } from "../replay/layers.tsx"
import { useRecordingRobot } from "../replay/use_robot_kind.ts"
import { useRecordingUrdf } from "../replay/use_urdf.ts"
import { UrdfRobot } from "../replay/urdf_robot.tsx"
import { descriptionStream } from "../replay/urdf_streams.ts"
import { DEFAULT_SIM, defaultSim, type SimSettings, SimWorld, useRecordingScene } from "../replay/sim_world.tsx"
import { issueDetail, issueSteps, issueText, type ReplayIssue, replayIssues } from "./warning_seek.ts"

function inRecording({ start, end }: Overview, t: number) {
    return Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(t) && start <= t && t <= end
}

export function Replay({ id, at }: { id: string; at?: number }) {
    const [overview, setOverview] = useState<Overview | null>(null)
    const [error, setError] = useState<string | null>(null)
    // bumped when the file changes under us (a stream edit): the view is rebuilt on the new file, same playhead
    const [version, setVersion] = useState(0)
    const [carried, setCarried] = useState<Partial<Playhead>>(at === undefined ? {} : { t: at })

    useEffect(() => {
        if (
            id.includes("\0") ||
            id.split("/").some((part) => !part || part === "." || part === "..")
        ) {
            setError("Invalid recording link.")
            return
        }
        let gone = false
        setError(null)
        replayApi.overview(id).then(
            (data) => {
                if (gone) return
                if (data?.id !== id) return setError("The recording does not match this link.")
                if (carried.t !== undefined && !inRecording(data, carried.t)) {
                    return setError("This moment is outside the recording.")
                }
                setOverview(data)
            },
            (e) => {
                if (gone) return
                const message = String(e?.message ?? e)
                setError(
                    `${message}. The file may be unfinished (still recording), damaged, or missing the streams the Replayer draws; try another recording.`,
                )
            },
        )
        return () => {
            gone = true
        }
    }, [id, version, carried])

    const back = (
        <Button
            variant="primary"
            onClick={() => go({ view: "library" })}
        >
            Back to the recordings
        </Button>
    )
    if (error) {
        return (
            <EmptyState
                layer
                icon="warn"
                tone="warn"
                title={id ? `Couldn't open ${id}` : "Couldn't open this replay link"}
                message={error}
                actions={back}
                data-testid="onboard-replay-error"
            />
        )
    }
    if (!overview) {
        return (
            <EmptyState
                layer
                icon="play"
                title="Replayer"
                message={
                    <>
                        <Spinner size={14} /> opening {id}…
                    </>
                }
            />
        )
    }
    return (
        <ErrorBoundary
            key={`${overview.id}#${version}`}
            fallback={({ error }) => (
                <EmptyState
                    layer
                    icon="warn"
                    tone="warn"
                    title={`Couldn't show ${overview.name}`}
                    message={`${
                        error instanceof Error ? error.message : String(error)
                    }. This browser may not support what the Replayer draws with (WebGL).`}
                    actions={back}
                    data-testid="replay-failed"
                />
            )}
        >
            <LiveReplay
                overview={overview}
                initial={carried}
                onReload={(playhead) => {
                    setCarried(playhead)
                    setOverview(null)
                    setVersion((v) => v + 1)
                }}
            />
        </ErrorBoundary>
    )
}

function LiveReplay({ overview, initial, onReload }: {
    overview: Overview
    initial?: Partial<Playhead>
    onReload: (playhead: Partial<Playhead>) => void
}) {
    const source = useMemo(() => new ReplaySource(overview.id, overview, initial), [overview.id])
    useEffect(() => {
        source.start()
        globalThis.__replay = source
        // the file changed (a stream edit, here or by the agent): start over on it, at the same moment
        source.onReload = () => {
            const { t, speed, loop } = source.playhead.get()
            onReload({ t, speed, loop })
        }
        return () => {
            source.close()
            if (globalThis.__replay === source) {
                delete globalThis.__replay
            }
        }
    }, [source])

    // the agent drives open players: POST api/replay/{id}/control → a `replay` event on the frontend topic `events`
    useBackendEvents((message: { type?: string; id?: string; action?: string; t?: number; speed?: number }) => {
        if (message.type !== "replay" || message.id !== overview.id) {
            return
        }
        if (message.action === "play") {
            source.play()
        } else if (message.action === "pause") {
            source.pause()
        } else if (message.action === "seek" && typeof message.t === "number") {
            source.seekTo(overview.start + message.t)
        } else if (message.action === "speed" && typeof message.speed === "number") {
            source.playhead.update({ speed: Math.min(16, Math.max(0.05, message.speed)) })
        }
    })

    // the recording as the Inspector has it, for the stops at its timed findings (ReplayView). It is asked for until
    // its inspection is in (a big file's comes later, with the backend's `recordings` change), then left alone
    const [inspected, setInspected] = useState(false)
    const [recording] = useBackendState<Recording & { inspection: Inspection | null }>(
        inspected ? null : "recordings",
        inspected ? {} : { url: `api/recordings/${encodeURIComponent(overview.id)}` },
    )
    useEffect(() => setInspected(!!recording?.inspection), [recording])

    return (
        <DataSourceProvider source={source}>
            <ReplayView overview={overview} recording={recording} source={source} onReload={onReload} />
        </DataSourceProvider>
    )
}

/** whether playback resumes when the scrub in progress ends */
let resumeAfterScrub = false

/** An issue in a line: when on the recording's clock, then what it is (warning_seek.ts). */
function issueLine(issue: ReplayIssue, start: number): string {
    return `${clock(issue.t - start)} · ${issueText(issue)}`
}

function ReplayView({ overview, recording, source, onReload }: {
    overview: Overview
    /** the recording as the Inspector has it (its inspection null until the file has been read), once it's in */
    recording: (Recording & { inspection: Inspection | null }) | undefined
    source: ReplaySource
    onReload: (playhead: Partial<Playhead>) => void
}) {
    const tf = useMemo(() => new TfTree(), [source])
    const head = useStore(source.playhead)
    const waiting = useStore(source.waiting)
    const { damaged } = useStore(source.status)
    const [goOnDamaged, setGoOnDamaged] = useState(false)
    const mobile = useMobile()
    const prompt = usePrompt()
    const [tab, setTab] = useState<SideTab | null>(() => (matchMedia("(max-width: 720px)").matches ? null : "layers"))
    const [expanded, setExpanded] = usePersistentState("replay.timeline.expanded", false)
    const [savedSettings, setSettings] = usePersistentState<ReplaySettings>("replay.view.v2", DEFAULT_SETTINGS)
    // settings saved before a setting existed get its default
    const settings = { ...DEFAULT_SETTINGS, ...savedSettings }
    // the layers: one per stream some dimos-react layer type draws; which are on and their settings persist
    const layers = useLayerManager({ storagePrefix: "dim-recordings.layers" })
    const issues = useTfIssues({ tf, layers: () => layers.layerFrames() })
    const [hovered, setHovered] = useState<string | null>(null)
    const [activeFixedFrame, setActiveFixedFrame] = useState("")
    // camera panels are remembered per recording (another recording's topics wouldn't be there)
    const [cameras, setCameras] = usePersistentState<CameraState>(`replay.cameras.${overview.id}`, {
        panels: [],
        main: null,
        seeded: false,
    })
    // a jump (seek, scrub's end, loop): the backend sends the TF tree as it was then, so the old one goes
    useEffect(() => {
        const off = source.onSeek(() => tf.clear())
        return () => {
            off()
        }
    }, [source, tf])

    const lanes = useStreamLanes({
        overview,
        expanded,
        layers,
        onEdited: (renamed) => {
            if (renamed) {
                // a camera panel showing a renamed stream follows the new name
                const from = `dimos/${renamed.from}/`
                setCameras((old) => ({
                    ...old,
                    panels: old.panels.map((panel) => ({
                        ...panel,
                        key: panel.key.startsWith(from)
                            ? `dimos/${renamed.to}/${panel.key.slice(from.length)}`
                            : panel.key,
                    })),
                }))
            }
            const { t, speed, loop } = source.playhead.get()
            onReload({ t, speed, loop })
        },
    })
    // the Inspector's timed findings as stops on this timeline (warning_seek.ts)
    const findings = useMemo(
        () => (recording ? replayIssues(recording, recording.inspection, overview) : []),
        [recording, overview],
    )
    // the Inspector's warnings with no stop here: no time of their own, or none on this recording's clock
    const untimed = useMemo(
        () => (recording?.inspection?.warnings ?? []).length - new Set(findings.map((issue) => issue.warning)).size,
        [recording, findings],
    )
    // picked: the one previous / next landed on (of findings at one moment, the one shown)
    const [picked, setPicked] = useState(-1)
    const { current, previous, next } = issueSteps(findings, head.t, picked)
    const finding: ReplayIssue | undefined = findings[current]
    // its stream is a camera's: the issue's line says so (no panel moves to it)
    const onCamera = overview.streams.some((stream) =>
        stream.name === finding?.warning.stream && stream.kind === "image"
    )
    /** previous / next: paused on the issue */
    const stopAt = (index: number) => {
        setPicked(index)
        source.pause()
        source.seekTo(findings[index].t)
    }
    // a tick on the scrubber's track per issue in the window on show (app.css draws --rp-issue-marks: 2px bars in one
    // gradient, issues within a quarter percent sharing a bar), under a full-height one for the current issue
    const marks = useMemo(() => {
        const { from, to } = lanes.view
        const percent = (t: number) => ((t - from) / Math.max(1e-9, to - from)) * 100
        const bars = (at: number[], height: string) =>
            `linear-gradient(90deg, ${
                at.map((p) => `transparent calc(${p}% - 1px), var(--rp-issue) 0 calc(${p}% + 1px), transparent 0`)
                    .join(", ")
            }) 0 0 / 100% ${height} no-repeat`
        const shown = findings.filter((issue) => issue.t >= from && issue.t <= to)
        const here = shown.includes(findings[current]) ? [bars([percent(findings[current].t)], "100%")] : []
        const all = [...new Set(shown.map((issue) => Math.round(percent(issue.t) * 4) / 4))]
        return [...here, ...(all.length ? [bars(all, "8px")] : [])].join(", ")
    }, [findings, current, lanes.view.from, lanes.view.to])
    /** the lane of the stream the current issue is in says so (no view moves to it) */
    const affected = (label: ReactNode) => (
        <Text tone="warn">
            <Icon name="warn" size={12} title="The current issue is in this stream" /> {label}
        </Text>
    )
    // the lanes as they are (no new list a frame), that one marked only while the playhead rests on an issue
    const marked = finding?.warning.stream
    const streamLanes = marked === undefined
        ? lanes.lanes
        : lanes.lanes.map((lane) => (lane.id === marked ? { ...lane, label: affected(lane.label) } : lane))
    const robotFrame = settings.followFrame || "base_link"
    // the robot model: the recording's URDF with its recorded meshes (the Controller's model), else a stand-in for what
    // the recording says it is (never a dog by default), unless picked in Settings for this recording
    const urdf = useRecordingUrdf(overview)
    const recordingRobot = useRecordingRobot(overview, tf, urdf.xml)
    const [robotChoice, setRobotChoice] = usePersistentState<RobotChoice>(`replay.robot.${overview.id}`, "auto")
    const urdfComplete = !!urdf.description && (urdf.meshesWanted === 0 || urdf.meshesRecorded > 0)
    const drawUrdf = robotChoice === "urdf" ? !!urdf.description : robotChoice === "auto" && urdfComplete
    // a sim run's world, with this viewer's look for it (grass is off on a software GPU unless turned on here)
    const { scene: simScene, problem: simProblem } = useRecordingScene(overview)
    const [savedSim, setSim] = usePersistentState<SimSettings>("replay.sim", DEFAULT_SIM)
    const sim = { ...defaultSim(), ...savedSim }
    const robotKind = drawUrdf ? null : robotChoice === "auto" ? recordingRobot?.kind ?? null : robotChoice
    // the 3D view shows only when it has something to draw: a stream a 3D layer draws (a camera's picture goes into 3D
    // only where TF places it, and TF counts by itself), the recording's URDF, or a sim world
    const has3d =
        overview.streams.some((stream) =>
            stream.count > 0 && (layerTypeFor(stream.type)?.id ?? "camera3d") !== "camera3d"
        ) || !!descriptionStream(overview.streams) || !!simScene
    // without it a camera fills the stage: the first, unless another was picked
    const stageCameras = has3d || cameras.main !== null ? cameras : { ...cameras, main: cameras.panels[0]?.id ?? null }
    const mainCamera = stageCameras.main !== null && cameras.panels.some((panel) => panel.id === stageCameras.main)

    const copyMoment = async () => {
        const { t } = source.playhead.get()
        if (!inRecording(overview, t)) return toast.error("This moment is outside the recording.")
        if (location.origin === "null") return toast.error("Open this recording on the server to copy a link.")
        const link = location.origin + location.pathname + replayHash(overview.id, t)
        if (await copyText(link).catch(() => false)) {
            toast.ok("Link copied")
        } else {
            prompt({ title: "Copy this link manually", defaultValue: link, confirmLabel: "Done" })
        }
    }

    return (
        <div className={`rp-page ${mobile ? "rp-mobile" : ""}`} data-testid="replayer">
            <TopBar
                left={
                    <>
                        <IconButton
                            icon="arrow-left"
                            label="Back to the recordings"
                            onClick={() => go({ view: "library" })}
                        />
                        <Text mono className="rp-title" title={overview.name}>{overview.name}</Text>
                        <IconButton icon="link" label="Copy link to this moment" onClick={copyMoment} />
                    </>
                }
                right={has3d && (
                    <SideTabs
                        value={tab}
                        onChange={(next: SideTab) => setTab(tab === next ? null : next)}
                    />
                )}
            >
                <Text muted small mono className="rp-detail">
                    {bytes(overview.size)} · {clock(overview.end - overview.start)} · {overview.streams.length} streams
                </Text>
            </TopBar>
            <div className={`rp-stage ${mainCamera ? "rp-camera-main" : ""}`}>
                {damaged && !goOnDamaged && (
                    <EmptyState
                        layer
                        icon="warn"
                        tone="warn"
                        title="This recording is damaged"
                        message={`${damaged}, so what plays from there on may be wrong.`}
                        actions={
                            <>
                                <Button variant="primary" onClick={() => setGoOnDamaged(true)}>Continue anyway</Button>
                                <Button onClick={() => go({ view: "library" })}>Back to the recordings</Button>
                            </>
                        }
                        data-testid="replay-damaged"
                    />
                )}
                {has3d && (
                    <Scene3D
                        className="rp-scene"
                        // the CAD view cube, top right (a face: look from there), as in the Controller; not in the corner view
                        viewCube={!mainCamera}
                        tf={tf}
                        fixedFrame={settings.fixedFrame || undefined}
                        followFrame={robotFrame}
                        robotFrame={robotFrame}
                        follow={settings.follow}
                        followTurns={settings.followTurns !== false}
                        onFollowChange={(follow: boolean) => setSettings((old) => ({ ...old, follow }))}
                        onViewer={(viewer: { fixedFrame: string; onFrame: (fn: () => void) => () => void }) => {
                            viewer.onFrame(() =>
                                setActiveFixedFrame((old) => (old === viewer.fixedFrame ? old : viewer.fixedFrame))
                            )
                        }}
                    >
                        <TfFeed />
                        <TopicLayers manager={layers} />
                        {settings.robotModel && robotKind && robotKind !== "urdf" && (
                            <RobotModel key={robotKind} kind={robotKind} frame={robotFrame} />
                        )}
                        {simScene && settings.simWorld && <SimWorld scene={simScene} settings={sim} />}
                        {settings.robotModel && drawUrdf && (
                            <UrdfRobot urdf={urdf} display={settings.urdfDisplay} opacity={settings.urdfOpacity} />
                        )}
                        <FrameHighlight frame={hovered} />
                        <TfFootnote issues={issues} onOpen={() => setTab("tf")} />
                        <SceneControls className="rp-scene-controls">
                            {mainCamera && (
                                <IconButton
                                    icon="expand"
                                    label="Make the 3D view fullscreen"
                                    onClick={() => setCameras((old) => ({ ...old, main: null }))}
                                />
                            )}
                        </SceneControls>
                        {settings.showStats && <SceneStats className="rp-stats" detailed rttMs={source.rttMs} />}
                        {tab && (
                            <SidePanel
                                tab={tab}
                                onClose={() => setTab(null)}
                                layers={layers}
                                tf={tf}
                                issues={issues}
                                activeFixedFrame={activeFixedFrame}
                                hovered={hovered}
                                onHover={setHovered}
                                settings={settings}
                                onSettings={(patch) => setSettings((old) => ({ ...old, ...patch }))}
                                robotChoice={robotChoice}
                                onRobotChoice={setRobotChoice}
                                recordingRobot={recordingRobot}
                                urdf={urdf}
                                drawUrdf={drawUrdf}
                                simScene={simScene}
                                simProblem={simProblem}
                                sim={sim}
                                onSim={(patch) => setSim((old) => ({ ...defaultSim(), ...old, ...patch }))}
                            />
                        )}
                    </Scene3D>
                )}
                <CameraPanels
                    topics={source.topics}
                    state={stageCameras}
                    onState={setCameras}
                    mobile={mobile}
                    has3d={has3d}
                />
                {head.scrubbing
                    ? <Badge className="rp-scrub-hint" tone="info">scrubbing · thumbnails until you let go</Badge>
                    : waiting && (
                        <Badge className="rp-scrub-hint" tone="info" data-testid="replay-loading">
                            <Spinner size={12} /> loading…
                        </Badge>
                    )}
            </div>
            {findings.length > 0 && (
                <div
                    className="rp-issues"
                    role="group"
                    aria-label="Issues in this recording"
                    data-testid="replay-issues"
                >
                    <IconButton
                        icon="skip-back"
                        size="sm"
                        label={previous < 0
                            ? "No earlier issue"
                            : `Previous issue: ${issueLine(findings[previous], overview.start)}`}
                        aria-disabled={previous < 0}
                        onClick={() => previous >= 0 && stopAt(previous)}
                    />
                    <Text
                        small
                        mono
                        className="rp-issues-count"
                        title={untimed
                            ? `${untimed} of the Inspector's warnings ${
                                untimed === 1 ? "has" : "have"
                            } no time on this recording's clock: no stop here`
                            : undefined}
                    >
                        {finding
                            ? `${current + 1} / ${findings.length}`
                            : `${findings.length} ${findings.length === 1 ? "issue" : "issues"}`}
                        {untimed > 0 && ` · ${untimed} untimed`}
                    </Text>
                    <IconButton
                        icon="skip-forward"
                        size="sm"
                        label={next < 0 ? "No later issue" : `Next issue: ${issueLine(findings[next], overview.start)}`}
                        aria-disabled={next < 0}
                        onClick={() => next >= 0 && stopAt(next)}
                    />
                    <Text
                        small
                        tone="warn"
                        className="rp-issues-what"
                        title={finding && issueDetail(finding)}
                        aria-live="polite"
                    >
                        {finding && (
                            <>
                                <Icon
                                    name={onCamera ? "camera" : "warn"}
                                    size={14}
                                    title={onCamera ? "Camera" : undefined}
                                />
                                {issueLine(finding, overview.start)}
                            </>
                        )}
                    </Text>
                </div>
            )}
            <PlaybackBar
                className="rp-playback"
                style={marks ? ({ "--rp-issue-marks": marks } as CSSProperties) : undefined}
                data-testid="timeline"
                start={overview.start}
                end={overview.end}
                value={head.t}
                playing={head.playing}
                scrubbing={head.scrubbing}
                onPlayPause={(play: boolean) => (play ? source.play() : source.pause())}
                onScrubStart={() => {
                    resumeAfterScrub = source.playhead.get().playing
                    source.playhead.update({ scrubbing: true, playing: false })
                }}
                onSeek={(t: number) => source.seekTo(t)}
                onScrubEnd={() => source.playhead.update({ scrubbing: false, playing: resumeAfterScrub })}
                speed={head.speed}
                onSpeedChange={(speed: number) => source.playhead.update({ speed })}
                loop={head.loop}
                onLoopChange={(loop: boolean) => source.playhead.update({ loop })}
                expanded={expanded}
                onExpandedChange={setExpanded}
                lanes={streamLanes}
                view={lanes.view}
                onViewChange={lanes.setView}
                keyboard
            />
        </div>
    )
}

declare global {
    var __replay: ReplaySource | undefined
}
