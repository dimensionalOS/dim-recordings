// theme-test.html: every themed view of the app with fixed sample data (fixtures.ts), for screenshots in every skin.
// ?section=<name> shows one section full-page (the screenshot tool captures one screen); no section stacks them all.
import "./install.ts"

import { createRoot } from "react-dom/client"
import { type ReactNode, useEffect } from "react"
import { AppProvider, memorySource } from "dimos-react"
import { setRenderingDefaults } from "dimos-react/three"
import { Library } from "../views/Library.tsx"
import { Replay } from "../views/Replay.tsx"
import { SettingsModal } from "../views/Settings.tsx"
import { ScanBar, SkeletonRows } from "../views/Loading.tsx"
import { Button, EmptyState } from "dimos-react"
import { LIST, OVERVIEW } from "./fixtures.ts"
import "../app.css"

setRenderingDefaults({ nearShrink: 1.5 })

const FOLDERS = { extraDirs: [], setExtraDirs: () => {} }
const FIRST = `[data-id="${LIST.sections[0].recordings[0].id}"]`

/** each section: what it renders, and what to click once it's up (a CSS selector, or a button's/tab's text or label) */
const SECTIONS: Record<string, { render: () => ReactNode; clicks?: string[] }> = {
    library: { render: () => <Library {...FOLDERS} />, clicks: [FIRST] },
    "inspector-tf": { render: () => <Library {...FOLDERS} />, clicks: [FIRST, "TF frames"] },
    "inspector-warnings": { render: () => <Library {...FOLDERS} />, clicks: [FIRST, "Warnings"] },
    "delete-dialog": { render: () => <Library {...FOLDERS} />, clicks: [FIRST, "Delete"] },
    transfer: { render: () => <Library {...FOLDERS} transfer /> },
    uploads: { render: () => <Library {...FOLDERS} />, clicks: ['[data-testid="uploads-button"]'] },
    settings: {
        render: () => (
            <SettingsModal
                open
                onClose={() => {}}
                sharedDir={LIST.dir}
                sharedCount={5}
                dirs={["~/datasets/field", "/mnt/missing"]}
                setDirs={() => {}}
                statuses={[
                    {
                        dir: "~/datasets/field",
                        path: "/home/robot/datasets/field",
                        prefix: "field",
                        count: 12,
                        error: null,
                    },
                    {
                        dir: "/mnt/missing",
                        path: "/mnt/missing",
                        prefix: "missing",
                        count: null,
                        error: "no such folder",
                    },
                ]}
                loaded
                unreadIn={(dir) => (dir ? 3 : 0)}
            />
        ),
    },
    loading: {
        render: () => (
            <div className="rec-library">
                <aside className="rec-list">
                    <ScanBar label="reading 3 of 12 recordings" value={0.25} />
                    <ScanBar label="scanning ~/datasets/field" />
                    <SkeletonRows count={6} />
                </aside>
                <section className="rec-detail">
                    <EmptyState
                        layer
                        icon="warn"
                        tone="warn"
                        title="Something went wrong"
                        message="the backend didn't answer (theme test sample)"
                        actions={<Button variant="primary">Back to the recordings</Button>}
                    />
                </section>
            </div>
        ),
    },
    replay: { render: () => <Replay id={OVERVIEW.id} /> },
    "replay-timeline": { render: () => <Replay id={OVERVIEW.id} />, clicks: ["Streams"] },
    "replay-camera-main": {
        render: () => <Replay id={OVERVIEW.id} />,
        clicks: ["Fill the stage (3D becomes a corner)"],
    },
    "replay-tf": { render: () => <Replay id={OVERVIEW.id} />, clicks: ["TF"] },
    "replay-settings": { render: () => <Replay id={OVERVIEW.id} />, clicks: ["Settings"] },
}

function find(target: string): HTMLElement | null {
    try {
        const hit = document.querySelector<HTMLElement>(target)
        if (hit) {
            return hit
        }
    } catch {
        // not a selector: a label
    }
    const candidates = [...document.querySelectorAll<HTMLElement>("button, [role=tab], [role=radio], [role=menuitem]")]
    return candidates.find((el) => el.getAttribute("aria-label") === target) ??
        candidates.find((el) => el.textContent?.trim() === target) ??
        candidates.find((el) => el.textContent?.trim().startsWith(target)) ?? null
}

/** clicks each target in turn, as soon as it's on the page (a few frames at most) */
function Clicks({ targets }: { targets: string[] }) {
    useEffect(() => {
        let index = 0
        let tries = 0
        let raf = 0
        const step = () => {
            if (index >= targets.length || tries > 600) {
                document.documentElement.dataset.themeTestReady = "1"
                return
            }
            const element = find(targets[index])
            if (element) {
                element.click()
                index++
                tries = 0
            } else {
                tries++
            }
            raf = requestAnimationFrame(step)
        }
        raf = requestAnimationFrame(step)
        return () => cancelAnimationFrame(raf)
    }, [])
    return null
}

const section = new URLSearchParams(location.search).get("section")
const root = createRoot(document.getElementById("root")!)
if (section && SECTIONS[section]) {
    const { render, clicks = [] } = SECTIONS[section]
    root.render(
        <AppProvider url={false} source={memorySource()}>
            {render()}
            <Clicks targets={clicks} />
        </AppProvider>,
    )
} else {
    // every section, one screen each, in its own frame (dialogs and fixed panels stay inside their section)
    const skin = document.documentElement.dataset.skin ?? "portal"
    root.render(
        <div className="theme-test-index">
            {Object.keys(SECTIONS).map((name) => (
                <section key={name}>
                    <h2>{name}</h2>
                    <iframe title={name} src={`?section=${name}&skin=${encodeURIComponent(skin)}`} />
                </section>
            ))}
            {section && <p>no section named {section}</p>}
        </div>,
    )
}
