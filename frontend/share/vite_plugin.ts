// Builds the page a shared clip opens with (backend/share/clip.ts puts a clip into it): share/player.html with its
// stylesheet and its script inlined, the script being player.js bundled with the inspector and the three.js it draws
// with into one classic script. One file with nothing to fetch, because a page opened from disk can't load modules
// or anything else beside it. No new dependency: three is the one the app already has.
import { readFileSync } from "node:fs"
import { build, type Plugin } from "vite"

const here = (name: string) => new URL(`./${name}`, import.meta.url).pathname
/** what the built page is called inside dist/ */
export const PLAYER_PAGE = "share/player.html"

/** text that can sit inside an inline <script> or <style>: nothing in it may close the element or open a comment */
const inline = (text: string) => text.replace(/<\/(script|style)/gi, "<\\/$1").replace(/<!--/g, "<\\!--")
/** where the page keeps the model of the clip's robot */
const ROBOT = /(<script type="application\/json" id="clip-robot">)[\s\S]*?(<\/script>)/

/** The player page as one HTML string. */
export async function playerPage(): Promise<string> {
    const built = await build({
        configFile: false,
        logLevel: "warn",
        root: here(""),
        build: {
            write: false,
            minify: true,
            target: "es2020",
            lib: { entry: here("player.js"), formats: ["iife"], name: "dimosClip" },
            rollupOptions: { output: { inlineDynamicImports: true } },
        },
    })
    const outputs = (Array.isArray(built) ? built : [built]).flatMap((result) =>
        "output" in result ? result.output : []
    )
    const script = outputs.find((file) => file.type === "chunk")
    if (!script || script.type !== "chunk") {
        throw new Error("the clip player didn't bundle")
    }
    // JSON again, so that it is one line with no "<" in it
    const robot = JSON.stringify(JSON.parse(readFileSync(here("robots/go2.json"), "utf8"))).replaceAll("<", "\\u003c")
    // replaced as functions: the bundle has `$&` and friends in it, which a replacement string would expand
    return readFileSync(here("player.html"), "utf8")
        .replace("/*clip-style*/", () => inline(readFileSync(here("player.css"), "utf8")))
        .replace("/*clip-player*/", () => inline(script.code))
        .replace(ROBOT, (_all, open: string, close: string) => open + robot + close)
}

/** Adds share/player.html to the app's build. */
export function clipPlayer(): Plugin {
    return {
        name: "clip-player",
        apply: "build",
        async generateBundle() {
            this.emitFile({ type: "asset", fileName: PLAYER_PAGE, source: await playerPage() })
        },
    }
}
