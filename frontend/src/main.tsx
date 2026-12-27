import { createRoot } from "react-dom/client"
import { AppProvider, chosenTheme, onDesktop } from "dimos-react"
import { setRenderingDefaults } from "dimos-react/three"
import { App } from "./App.tsx"
import "./app.css"

// voxels within 1.5 m of the camera shrink, so flying up to a wall shows what's behind it (Settings → Rendering overrides)
setRenderingDefaults({ nearShrink: 1.5 })

// Desktop's skin (followed live), the zenoh-gateway data source, toasts and dialogs: dimos-react's AppProvider
const root = createRoot(document.getElementById("root")!)
const light = matchMedia("(prefers-color-scheme: light)")
function render() {
    const skin = !onDesktop() && !chosenTheme() && light.matches ? "research" : undefined
    root.render(
        <AppProvider url={false} theme={{ skin }}>
            <App />
        </AppProvider>,
    )
}
render()
light.addEventListener("change", render)
