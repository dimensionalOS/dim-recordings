# Theme inventory: dim-recordings

Where the app's own code sets a visual value (colors, gradients, shadows, radii, fonts, colors-as-opacity, 3D/SVG
colors), before Desktop's theme system changes. Taken at 44f7b6b (v0.4.12 + docs).

Classes: **(a)** reads a Desktop theme token today (named); **(b)** hardcoded but should come from the theme (token
proposed); **(c)** legitimately fixed (data, brand, image, sample).

Most of the UI is dimos-react (v0.3.16) components, which read the tokens themselves; they are listed per view and
not counted (their own inventory belongs to dimos-react). Font sizes (13px, 10.5px, ...) are layout, not theme values;
the family each one uses is the token named.

## Theme test page

`frontend/theme-test.html` (built to `dist/theme-test.html`, served at `/apps/dim-recordings/theme-test.html`).
`?skin=<id>` picks the skin, `?section=<name>` shows one section full-page; no section stacks every section, one
screen each, in iframes. Fixed data (`src/theme_test/fixtures.ts`), no backend (`src/theme_test/stubs.ts` answers
fetch, the Replayer's playback socket with a made-up room scan, TF and camera frame, and silences the zenoh-gateway
socket), frozen clock (2026-06-18 15:00 UTC), seeded `Math.random`, animations and transitions off.

| Section | What it shows |
| --- | --- |
| `library` | list (date groups, ready / path / pending / no-preview thumbnails, warning and upload badges, scan bar, footer with disk bar) + Inspector (preview, facts, notes, warnings, Streams table with coverage bars) |
| `inspector-tf` | the Inspector's TF frames tab (a frame with two parents) |
| `inspector-warnings` | the Inspector's Warnings tab |
| `delete-dialog` | the Delete modal over the library |
| `transfer` | the Transfer dialog (a drive with two recordings, a copy in progress) |
| `uploads` | the Uploads tray over the library (uploading, done, failed) |
| `settings` | the Settings modal (folders to scan, one missing) |
| `loading` | scan bars, skeleton rows, the error empty state |
| `replay` | the Replayer: 3D view (room scan, TF frames, robot), Layers panel, camera panel, playback bar |
| `replay-timeline` | the Replayer with the stream lanes open |
| `replay-camera-main` | the camera filling the stage, 3D in the corner |
| `replay-tf` | the Replayer's TF panel |
| `replay-settings` | the Replayer's Settings panel |

`html[data-theme-test-ready]` is set once a section's clicks are done. Shots need WebGL: headless Chrome with
`--disable-gpu` only gets it with `--enable-unsafe-swiftshader`. Two runs of every section match pixel for pixel except
the Replayer's, where a few anti-aliased pixels of the route line move (about 0.01% of the image).

## dimos-react components per view (themed inside dimos-react, not counted)

- `frontend/src/replay/cameras.tsx`: DEPTH_COLORMAPS, FloatingPanel, IMAGE_OVERLAY_TYPES, IconButton, ImageView, NumberInput, Select, Text
- `frontend/src/replay/lanes.tsx`: Toggle
- `frontend/src/replay/side.tsx`: Field, FramePicker, IconButton, KeyValue, LayersPanel, Panel, ROBOT_KINDS, RenderingSettings, Segmented, Slider, Tabs, Text, TfPanel, Toggle
- `frontend/src/replay/urdf_robot.tsx`: Kinematics
- `frontend/src/views/Inspector.tsx`: Alert, Badge, Button, Chip, IconButton, KeyValue, Menu, Progress, Segmented, Table, Tabs, Text, TextArea, Tree
- `frontend/src/views/Library.tsx`: Alert, Badge, Button, Checkbox, Chip, ContextMenu, EmptyState, IconButton, ListRow, Menu, Modal, Progress, SearchInput, StatusDot, Text
- `frontend/src/views/Loading.tsx`: ListRow, Progress, Skeleton, Spinner, Text
- `frontend/src/views/Replay.tsx`: Badge, Button, DataSourceProvider, EmptyState, ErrorBoundary, FrameHighlight, IconButton, PlaybackBar, RobotModel, Scene3D, SceneControls, SceneStats, Spinner, Text, TfFeed, TfFootnote, TfTree, TopBar, TopicLayers
- `frontend/src/views/Settings.tsx`: Button, IconButton, ListRow, Modal, Spinner, Text, TextInput
- `frontend/src/views/Thumbnail.tsx`: Icon
- `frontend/src/views/Transfer.tsx`: Alert, Button, Checkbox, Heading, IconButton, Modal, Progress, Text
- `frontend/src/views/Uploads.tsx`: Alert, Button, FloatingPanel, IconButton, Progress, Text

## Values set by the app's own code

| Component / view | File:line | Value | Class | Token (today, or proposed) |
| --- | --- | --- | --- | --- |
| page (`body`) | frontend/src/app.css:10 | `background: var(--bg)` | a | --bg |
| page (`body`) | frontend/src/app.css:11 | `color: var(--fg)` | a | --fg |
| page (`body`) | frontend/src/app.css:12 | `font-family: var(--sans)` | a | --sans |
| Library list (`.rec-list`) | frontend/src/app.css:38 | `border-right: 1px solid var(--border)` | a | --border |
| Library list (`.rec-list`) | frontend/src/app.css:39 | `background: var(--surface)` | a | --surface |
| Library list (`.rec-list-head`) | frontend/src/app.css:46 | `border-bottom: 1px solid var(--hair)` | a | --hair |
| Library list (`.rec-title`) | frontend/src/app.css:49 | `font: 400 13px var(--display)` | a | --display |
| Library list (`.rec-title`) | frontend/src/app.css:50 | `letter-spacing: var(--display-track, var(--track-label))` | a | --display-track, --track-label |
| Library list (`.rec-title`) | frontend/src/app.css:51 | `text-transform: var(--display-case, var(--label-case))` | a | --display-case, --label-case |
| Library list (`.rec-group`) | frontend/src/app.css:67 | `background: var(--surface)` | a | --surface |
| Library list (`.rec-group-label`) | frontend/src/app.css:70 | `font: 500 10.5px var(--mono)` | a | --mono |
| Library list (`.rec-group-label`) | frontend/src/app.css:71 | `letter-spacing: var(--track-label)` | a | --track-label |
| Library list (`.rec-group-label`) | frontend/src/app.css:72 | `text-transform: var(--label-case)` | a | --label-case |
| Library list (`.rec-group-label`) | frontend/src/app.css:73 | `color: var(--muted-fg)` | a | --muted-fg |
| Library list (`.rec-list-foot`) | frontend/src/app.css:90 | `border-top: 1px solid var(--hair)` | a | --hair |
| preview thumbnail (list rows, Inspector) (`.rec-thumb`) | frontend/src/app.css:116 | `border-radius: var(--radius-sm)` | a | --radius-sm |
| preview thumbnail (list rows, Inspector) (`.rec-thumb`) | frontend/src/app.css:117 | `background-color: var(--scene-bg, var(--bg))` | a | --bg, --scene-bg |
| preview thumbnail (list rows, Inspector) (`.rec-thumb-placeholder`) | frontend/src/app.css:126 | `font: 10px var(--mono)` | a | --mono |
| preview thumbnail (list rows, Inspector) (`.rec-thumb-placeholder`) | frontend/src/app.css:127 | `color: var(--muted-fg)` | a | --muted-fg |
| preview thumbnail (list rows, Inspector) (`.rec-thumb-placeholder`) | frontend/src/app.css:128 | `border: 1px dashed var(--border)` | a | --border |
| preview thumbnail (list rows, Inspector) (`.rec-thumb-bar`) | frontend/src/app.css:135 | `background: var(--primary)` | a | --primary |
| preview thumbnail (list rows, Inspector) (`.rec-path-frame`) | frontend/src/app.css:143 | `stroke: var(--hair)` | a | --hair |
| preview thumbnail (list rows, Inspector) (`.rec-path-line`) | frontend/src/app.css:147 | `stroke: var(--primary)` | a | --primary |
| preview thumbnail (list rows, Inspector) (`.rec-path-start`) | frontend/src/app.css:152 | `fill: var(--ok)` | a | --ok |
| preview thumbnail (list rows, Inspector) (`.rec-path-end`) | frontend/src/app.css:156 | `stroke: var(--warn)` | a | --warn |
| preview thumbnail (list rows, Inspector) (`.rec-path-scale`) | frontend/src/app.css:163 | `font: 9px var(--mono)` | a | --mono |
| preview thumbnail (list rows, Inspector) (`.rec-path-scale`) | frontend/src/app.css:164 | `color: var(--muted-fg)` | a | --muted-fg |
| Inspector preview (`.rec-film`) | frontend/src/app.css:220 | `border: 1px solid var(--border)` | a | --border |
| Inspector preview (`.rec-film`) | frontend/src/app.css:221 | `border-radius: var(--radius-lg)` | a | --radius-lg |
| Inspector preview (`.rec-film`) | frontend/src/app.css:222 | `background: var(--scene-bg, var(--bg))` | a | --bg, --scene-bg |
| Inspector preview (`.rec-film:focus-visible`) | frontend/src/app.css:226 | `border-color: var(--primary)` | a | --primary |
| Inspector Streams coverage bars + legend (`.rec-covbar`) | frontend/src/app.css:284 | `border-radius: var(--radius-pill)` | a | --radius-pill |
| Inspector Streams coverage bars + legend (`.rec-covbar`) | frontend/src/app.css:285 | `background: color-mix(in srgb, var(--danger) 35%, transparent)` | a | --danger |
| Inspector Streams coverage bars + legend (`.rec-covbar i`) | frontend/src/app.css:295 | `background: var(--primary)` | a | --primary |
| Inspector Streams coverage bars + legend (`.rec-covbar b`) | frontend/src/app.css:298 | `background: var(--warn)` | a | --warn |
| Inspector Streams coverage bars + legend (`.rec-legend i`) | frontend/src/app.css:305 | `border-radius: var(--radius-pill)` | a | --radius-pill |
| Inspector Streams coverage bars + legend (`.rec-lg-msg`) | frontend/src/app.css:308 | `background: var(--primary)` | a | --primary |
| Inspector Streams coverage bars + legend (`.rec-lg-gap`) | frontend/src/app.css:311 | `background: color-mix(in srgb, var(--danger) 35%, transparent)` | a | --danger |
| Inspector Streams coverage bars + legend (`.rec-lg-drop`) | frontend/src/app.css:314 | `background: var(--warn)` | a | --warn |
| Uploads tray (`.rec-upload`) | frontend/src/app.css:333 | `border-bottom: 1px solid var(--hair)` | a | --hair |
| Transfer dialog (`.rec-transfer-row`) | frontend/src/app.css:347 | `border-bottom: 1px solid var(--hair)` | a | --hair |
| Replayer Layers panel (`.rp-layer`) | frontend/src/app.css:448 | `border-bottom: 1px solid var(--hair)` | a | --hair |
| Replayer camera panel (`.rp-camera-info`) | frontend/src/app.css:474 | `color: var(--muted-fg)` | a | --muted-fg |
| Replayer camera panel (`.rp-camera-info[data-quality="low"]`) | frontend/src/app.css:478 | `color: var(--warn)` | a | --warn |
| Replayer camera-main layout (`.rp-camera-main-head`) | frontend/src/app.css:505 | `background: var(--surface)` | a | --surface |
| Replayer camera-main layout (`.rp-camera-main-head`) | frontend/src/app.css:506 | `border-bottom: 1px solid var(--border)` | a | --border |
| Replayer camera-main layout (`.rp-camera-main .rp-scene`) | frontend/src/app.css:518 | `border: 1px solid var(--border-strong)` | a | --border-strong |
| Replayer camera-main layout (`.rp-camera-main .rp-scene`) | frontend/src/app.css:519 | `border-radius: var(--radius-lg)` | a | --radius-lg |
| first-paint fallback before /theme.css loads | frontend/index.html:10 | `background: var(--bg, #05070d)` | a | --bg (the `#05070d` fallback is the bundled Portal page color, kept by dim-app's vendor.js) |
| URDF robot, collision geometry | frontend/src/replay/urdf.ts:90 | `"#ff8a3d"` (three.js material) | b | --orange (or a new scene "collision" token) |
| URDF robot, a link with no material | frontend/src/replay/urdf.ts:93 | `"#d9dde3"` (three.js material) | b | a new scene token for the default robot material (closest today: --muted-fg) |
| URDF robot, a link's own material | frontend/src/replay/urdf.ts:92 | `new THREE.Color(item.color)` | c | data: the URDF's material |
| sim world meshes | frontend/src/replay/sim/sceneData.ts:64, :193, :217 | `new THREE.Color().setRGB(r, g, b)` | c | data: the recorded scene's colors |
| sim world, textured material tint | frontend/src/replay/sim/sceneData.ts:201 | `material.color.set(0xffffff)` | c | neutral tint so the texture shows as recorded |
| sim world lights | frontend/src/replay/sim/sceneData.ts:225 | `new THREE.Color(...light.diffuse)` | c | data: the recorded lights |
| sim world grass | frontend/src/replay/sim/grass.ts:159 | `tint.setHSL(...)` from the ground's color | c | data: derived from the recorded ground |
| app icon | frontend/public/icon.svg:14-15, :32-37, :57-58, :64 | gradient `#e6d4ff → #8b5cff`, scan-row grays `#fff/#e2e2e2/#c2c2c2`, bloom `#fffaf0` @ .24, glyph opacity .6 | c | brand (the icon migration to icon.* vars is a separate step) |

Every other color the app shows comes from dimos-react components (above) or from data: the preview sprites and camera
frames are images; the path thumbnail's SVG is colored by the `.rec-path-*` rules above.

## Counts

- (a) reads a theme token: 49 (48 in app.css, every one a token; 1 first-paint fallback)
- (b) hardcoded, should be themed: 2 (the URDF collision and default-material colors)
- (c) legitimately fixed: 6 rows (URDF/sim data colors, the app icon)
