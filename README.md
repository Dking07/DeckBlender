# DeckBlender

Run Blender commands straight from [Deckboard](https://github.com/rivafarabi/deckboard) buttons. DeckBlender sends actions directly to Blender over a local connection on your PC, so Blender does not even need to be the focused window when you press a button.

## What you need

- **Deckboard** desktop app on Windows, macOS, or Linux.
- **Blender 3.2 or newer** (including 4.x and 5.x). Older versions (2.8–3.1) are not supported.

## Install

Download both ready-to-use files from the [Releases](https://github.com/Dking07/DeckBlender/releases) page:

- `deckblender_bridge.py` (goes into Blender)
- `deckblender.asar` (goes into Deckboard)

### 1. Add the bridge to Blender

1. Open Blender and go to **Edit → Preferences → Add-ons**.
2. Install `deckblender_bridge.py`:
   - In **Blender 4.2 or newer**, click the **▾** arrow in the top-right corner and choose **Install from Disk...**.
   - In **Blender 3.2 to 4.1**, click **Install...** in the top-right corner.
3. Turn on the checkbox next to **System: DeckBlender Bridge**.
4. Expand its preferences to check the status line. It should say:
   ```text
   Status: Running on http://127.0.0.1:5055
   ```

Leave the port at `5055` and the token empty for your first test.

### 2. Add the extension to Deckboard

1. Copy `deckblender.asar` into your Deckboard extensions folder:
   - **Windows:** `%USERPROFILE%\deckboard\extensions\`
   - **macOS / Linux:** `~/deckboard/extensions/`
2. Close Deckboard completely (including the system tray icon on Windows) and open it again.

### 3. Check that both sides talk to each other

1. Open **Deckboard → Settings → Extensions → DeckBlender**. The defaults already match Blender (`127.0.0.1`, port `5055`, timeout `2000`, empty token).
2. Create a button, choose **DeckBlender → Check Blender Connection**, and press it while Blender is open.
3. A desktop notification will show the Blender version and address (or the error if something failed). Make sure OS notifications are enabled for Deckboard if you do not see the toast; on systems without notification support, DeckBlender falls back to a popup dialog.

## How to set up a button

Create or edit a button in Deckboard, pick **DeckBlender**, and choose **Execute Operator / Keymap**.

| Field | What to enter |
| --- | --- |
| Operator ID | The Blender command name in lowercase, like `mesh.primitive_cube_add`. |
| Space Type (Context) | The editor where the command runs. `VIEW_3D` is the default. Pick `EMPTY` to use whatever area is currently active. |
| Properties (Optional JSON) | Extra options for the command in JSON format, like `{"mode":"EDIT"}`. Leave it blank if the command does not need any. |

A few quick examples to try:

- Add a cube in the 3D Viewport: `mesh.primitive_cube_add` with Space Type `VIEW_3D` and empty properties.
- Switch to Edit Mode: `object.mode_set` with Space Type `VIEW_3D` and properties `{"mode":"EDIT"}`.
- Play or pause the timeline: `screen.animation_play` with Space Type `VIEW_3D` and empty properties.

> Some interactive tools that wait for mouse movement right away (such as unparameterized `transform.*` actions) may fail their context check or expect cursor input in the viewport.

### Shortcuts created with RMB → Assign Shortcut

When you right-click a UI toggle or property in Blender and pick **Assign Shortcut**, Blender stores it under **Edit → Preferences → Keymap → Window** using `wm.context_toggle` (or `wm.context_set_*`). When you press the shortcut in Blender, Blender uses the editor under your mouse cursor to populate `space_data`.

When configuring that same shortcut in Deckboard, watch out for two things:

1. **Use the owning editor as Space Type, not `EMPTY`:** If the attribute path starts with `space_data.` (for example, the **3D Cursor** overlay toggle), pick the editor that owns it (`VIEW_3D` for 3D Viewport overlays, `IMAGE_EDITOR` for UV/Image Editor, `NODE_EDITOR` for Node Editor, etc.). With `EMPTY`, `space_data` is `None` and the bridge returns `HTTP 409` (`PASS_THROUGH`).
2. **Use `data_path` as the JSON key:** Blender labels the field **Context Attributes:** in the Keymap UI, but the actual RNA property name is `data_path`.

Example — toggle **3D Cursor** overlay in the 3D Viewport:

- **Operator ID:** `wm.context_toggle`
- **Space Type (Context):** `VIEW_3D`
- **Properties (Optional JSON):** `{"data_path":"space_data.overlay.show_cursor"}`

## Finding Operator IDs

Blender's full list of operators and their parameters lives in the official Python API documentation, which stays in sync with every Blender release:

- [Blender Operators Reference (`bpy.ops`)](https://docs.blender.org/api/current/bpy.ops.html)

When you are inside Blender, there is an even faster way to grab an ID:

1. Go to **Edit → Preferences → Interface → Display** and enable **Python Tooltips**.
2. Hover over any button or menu item in Blender. The tooltip shows `bpy.ops.<category>.<name>` — drop the `bpy.ops.` part and paste the rest into Deckboard.
3. You can also browse existing shortcut IDs under **Edit → Preferences → Keymap** or see commands you just ran in the **Info** editor.

## Optional settings

The **Auth Token** is an optional password that prevents other programs on your PC from sending commands to Blender without permission. On a personal computer you can usually leave it blank, since the bridge only accepts local connections (`127.0.0.1`), blocks requests from web browsers, and validates every operator before running it. On a shared PC, or if you want an extra layer of protection, set the same token in both Blender and Deckboard; any request with a missing or wrong token gets rejected with `HTTP 401`.

If you change the port or the auth token, update both Blender's **DeckBlender Bridge** preferences and Deckboard's **DeckBlender** extension settings so they match. After changing a setting inside Blender, click **Restart Bridge Server**.

The bridge never writes your token to logs.

## Troubleshooting

| Problem | What to check |
| --- | --- |
| No notification after pressing Check Blender Connection | System notifications may be disabled for Deckboard (for example Do Not Disturb on Windows). Enable notifications for Deckboard in your OS settings to see the toast without stealing focus from Blender. |
| Connection failed (`CONNECTION_FAILED`) | Make sure Blender is open, **DeckBlender Bridge** is enabled, the status says `Running`, and both apps use the same port. |
| Timed out (`TIMEOUT`) | Blender is busy (for example rendering or waiting on a dialog). Wait for it to finish, or raise **Request Timeout (ms)**. |
| Unauthorized (`HTTP 401`) | Your token in Deckboard does not match Blender. Re-enter both and click **Restart Bridge Server** in Blender. |
| Operator not found (`HTTP 404`) | Double-check the spelling and make sure the Operator ID is lowercase without the `bpy.ops.` prefix. |
| Wrong context (`HTTP 409`) | The selected **Space Type** is not open in Blender, the command cannot run in your current mode or selection, or the operator returned `PASS_THROUGH` (for example `wm.context_toggle` with `space_data.*` under `EMPTY`). Try opening that editor, switching modes, choosing the owning editor Space Type, or choosing `EMPTY` for global `Window`/`Screen` operators. |
| Invalid input (`VALIDATION_ERROR`) | Check that the host is a loopback address (`127.0.0.1`, `localhost`, or `::1`), the port is `1024`–`65535`, the operator looks like `category.name`, and properties are valid JSON. |
| Port already in use | Another program or Blender window is using port `5055`. Pick a different port in both apps and restart the bridge. |

## Build from source

This section is only for contributors or anyone who prefers packaging the extension locally.

### Requirements

- Node.js and `npm`
- Python 3 (for the add-on unit tests)
- [`deckboard-kit-cli`](https://github.com/rivafarabi/deckboard-kit-cli) (only needed to build the `.asar` file)

### Architecture

- `index.js` exposes the `DeckBlender` extension (`execute-keymap` and `check-connection`) using `deckboard-kit` `^1.0.0`.
- `src/validator.js` validates loopback hosts, ports, timeouts, optional tokens, lowercase operator IDs, `spaceType` allow-list values, and flat JSON properties.
- `src/blenderClient.js` talks to the bridge using Node's built-in `http` module with explicit timeouts and sanitized errors.
- `src/notifier.js` shows connection check results and errors via Electron `Notification`, falling back to `dialog.showMessageBox` when notifications are unsupported.
- `addon/deckblender_bridge.py` runs a stdlib-only `ThreadingHTTPServer` bound to `127.0.0.1`, pushes requests into a bounded `queue.Queue`, and executes operators on Blender's main thread via `bpy.app.timers` and `bpy.context.temp_override`.

### Commands

```bash
git clone https://github.com/Dking07/DeckBlender.git
cd DeckBlender
npm install

npm run lint        # ESLint on index.js, src/, and test/
npm test            # Node.js unit and contract tests (node --test)
npm run test:addon  # Python syntax check + stdlib unittest suite
```

To build `dist/deckblender.asar` without installing the CLI globally:

```bash
npx -p deckboard-kit-cli deckboard-kit --build
```

If you have `deckboard-kit-cli` installed globally (`npm install -g deckboard-kit-cli`):

```bash
npm run build        # Build dist/deckblender.asar
npm run install:ext  # Build and copy into Deckboard's extensions folder
```

### HTTP bridge contract

| Endpoint | Method | Payload | Response |
| --- | --- | --- | --- |
| `/health` | `GET` | — | `{ ok, blenderVersion, protocol }` |
| `/execute` | `POST` | `{ operator, spaceType?, properties? }` | `{ ok, operator, result }` |

## Contributing

Issues and pull requests are welcome at [github.com/Dking07/DeckBlender](https://github.com/Dking07/DeckBlender). Keep changes focused, avoid unnecessary dependencies, and run `npm run lint`, `npm test`, and `npm run test:addon` before opening a PR.

## License

MIT — Copyright (c) 2026 Dking. See [LICENSE](LICENSE).
