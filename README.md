<p align="center">
  <img src="assets/readme/icon.png" width="88" alt="">
</p>

<h1 align="center">EasyShot</h1>

<p align="center">
  Capture your screen, annotate screenshots, and edit videos on macOS and Windows.<br>
  Work locally without an account.
</p>

<p align="center">
  <strong><a href="https://easyshot.org/">Download EasyShot at easyshot.org</a></strong> ·
  <a href="#build-from-source">Build from source</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="https://github.com/NexoraForgeStudio/EasyShot/issues">Issues</a>
</p>

## Edit screenshots

Capture a region, a window, or a scrolling page. Highlight key numbers, point out trends with arrows, and choose a background before copying the image.

![Highlighting the visitor count, pointing to a traffic peak, and changing the background](assets/readme/annotate.gif)

## Edit videos

Frame your recording with a gradient, split a clip, and zoom in on a detail. Preview the edit before exporting an MP4 or GIF.

![Splitting a clip, zooming in on the Pulse chart, and opening export settings in EasyShot’s dark theme](assets/readme/video.gif)

## AI editing

Ask EasyShot to cut pauses, add captions, or follow clicks with the camera. Preview the changes before applying them.

Use Ollama locally or connect an external API. If you select an external API, it receives your instructions and draft context. Frame analysis and transcription stay local.

[Set up AI editing and automation](docs/ai-editing.md)

## Keyboard shortcuts

| Action | macOS | Windows |
| --- | --- | --- |
| Show EasyShot | ⌘ Shift 1 | Ctrl Shift 1 |
| Capture a region | ⌘ Shift 2 | Ctrl Shift 2 |
| Capture a scrolling page | ⌘ Option X | Ctrl Alt X |
| Recognize text offline | ⌘ Option T | Ctrl Alt T |
| Read a QR code | ⌘ Option B | Ctrl Alt B |
| Open a whiteboard | ⌘ Option W | Ctrl Alt W |
| Show recording controls | ⌘ Option Z | Ctrl Alt Z |

Customize shortcuts in Settings. You can also pin screenshots above other windows and reopen captures from local history.

## Build from source

Use Node.js 26 with npm. Build on the target operating system. Linux and cross-compilation are currently unsupported.

**macOS** — Install Xcode Command Line Tools, then run:

```sh
npm ci
npm run build:ffmpeg
npm run dev
```

Grant Screen Recording access when prompted. Some features also need Accessibility, microphone, or camera permission. Native helpers use ad hoc signatures by default. Set `CODESIGN_IDENTITY` to your own signing identity for stable development signatures.

**Windows x64** — Install the .NET 8 SDK and MSYS2 with MinGW-w64 GCC, zlib, NASM, and Make. Set `MSYS2_ROOT` if MSYS2 is outside its default location. In PowerShell, run:

```powershell
npm ci
npm run setup:windows
npm run dev
```

The initial media build downloads and verifies pinned FFmpeg and LAME source archives. On macOS, the converters load libmp3lame from their own directory. Rebuild older Homebrew-linked engines with `npm run build:ffmpeg`. Subsequent launches can use `npm start` until you change the code.

## Development

| Command | Purpose |
| --- | --- |
| `npm run build` | Build native helpers, type-check both processes, and bundle the app |
| `npm test` | Run the Node test suite after building |
| `npm run test:windows` | Run the Windows-focused test suite |
| `npm run test:e2e` | Run Playwright tests in a graphical session |

The React interface lives in `src/`. Electron services and IPC live in `electron/`. Swift and .NET helpers live in `native/`.

## Distribution

Local builds have automatic updates disabled by default. Before distributing a fork, review the application identifiers, signing settings and [third-party license obligations](THIRD_PARTY.md).

## Contributing

Open an issue with your OS version, app version, reproduction steps, and expected result. Remove private content from screenshots and logs. For a [pull request](CONTRIBUTING.md), keep the change focused, add a regression test where practical, and list the platforms you tested.

Follow the [security policy](SECURITY.md) for private reports.

## License

EasyShot is licensed under the [GNU General Public License v3.0 only](LICENSE). Commercial use and modification are permitted. If you distribute a modified version, license it under GPLv3 and make the corresponding source available as required by the license. See [Third-party software](THIRD_PARTY.md) for component licenses and binary distribution requirements.
