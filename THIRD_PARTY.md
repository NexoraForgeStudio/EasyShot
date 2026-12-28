# Third-party software

EasyShot's GPL-3.0-only license applies to EasyShot's own code. Dependencies retain their licenses. The [lockfile](package-lock.json) records exact npm versions and integrity hashes. This inventory helps release maintainers assemble notices. It does not replace the license texts or the corresponding source for a binary release.

## Direct application dependencies

| Component | License | Role |
| --- | --- | --- |
| [Mediabunny 1.66.8](https://github.com/Vanilagy/mediabunny/tree/v1.66.8) | MPL-2.0 | Local MP4 demux and frame audit |
| React and React DOM | MIT | Interface |
| Phosphor Icons for React | MIT | Interface icons |
| Model Context Protocol TypeScript SDK | MIT | Local tools |
| Zod | MIT | Schema validation |
| electron-updater | MIT | Desktop updates |
| jsQR | Apache-2.0 | QR decoding |
| zxing-wasm | MIT, Apache-2.0, BSD-3-Clause | Barcode reading and writing |

The full [zxing-wasm module](https://github.com/Sec-ant/zxing-wasm#licenses) includes the MIT wrapper, the Apache-2.0 C++ bridge and ZXing-C++, and the BSD-3-Clause Zint encoder. Version 3.1.5 reports [this ZXing-C++ revision](https://github.com/zxing-cpp/zxing-cpp/tree/2ecec3f5be0ee803f6e14a5a2c7028c0cfe525b4). Include notices for the embedded components as well as the wrapper.

## Binary distribution checklist

- Preserve the copyright and license texts for all bundled JavaScript, icons, fonts, WebAssembly, and runtime components, including required NOTICE files. Check the installed artifacts and the final package, including bundled and minified code.
- Include Electron's LICENSE and LICENSES.chromium.html. Check the licenses of native runtimes delivered with the Windows helpers.
- The [media build script](scripts/build-ffmpeg.mjs) disables GPL and nonfree FFmpeg options. Check the actual configuration, [FFmpeg licensing terms](https://ffmpeg.org/legal.html), [LAME](https://lame.sourceforge.io/) and zlib for each target. Provide the applicable license texts, source, patches, build instructions and a way to replace or relink LGPL components as required.
- Supply corresponding source for the exact EasyShot version being distributed, including build scripts and source for covered bundled components. Verify that a clean device can run the packaged application without developer tools or Homebrew.

## Packaged files and source

The packaging hook generates a `licenses` directory containing the application license, production npm notices, Electron and Chromium notices, and license texts for the bundled barcode engine. The Windows build also resolves the .NET runtime notices from the published helper's restore metadata. The MIT text for lazy-val 1.0.5 is reconstructed from the standard MIT terms and its published metadata, as explained in [the notice](licenses/lazy-val-MIT.txt).

The `ffmpeg` directory contains the media engine, [LAME](https://lame.sourceforge.io/) shared library, license texts, source archives, checksums, and build script. The build removes the obsolete lame_init_old export from LAME 3.100. On macOS it also changes the library install name to `@loader_path/libmp3lame.0.dylib`. The source archive remains unmodified. Windows uses the corresponding DLL and includes zlib and its notice.

To rebuild these components, use the exact source checkout matching the binary and point `EASYSHOT_SOURCE_CACHE` at the packaged media directory. Run `npm run build:ffmpeg` on the target platform. To use a modified LAME, apply your changes after extraction in the script and rebuild. The shared encoder may also be replaced with an ABI-compatible build in a local copy. Modifying a signed application can require signing that copy again.

Release maintainers must publish the corresponding EasyShot source alongside each binary and retain build instructions, notices, and any additional source required by the distributed components.

The studio sticker set uses Phosphor Icons (MIT). See [license](licenses/Phosphor-MIT.txt).

## Studio soundtrack and test media

The bundled instrumental `public/studio-score.mp3` is an original 20-second loop created with OpenAI Sound for EasyShot. No third-party recordings or system voice files are bundled. Narration can use authorized recordings or a separately installed speech provider. The OpenCV street footage referenced by the optional tests is not redistributed with EasyShot.

The optional person tracker bundles the MIT-licensed [Pico facefinder cascade](https://github.com/nenadmarkus/pico/blob/7d550c7/rnt/cascades/facefinder) by Nenad Markus. Its [license](src/assets/pico/LICENSE) ships as `Pico-MIT.txt` in the packaged notices. Detection runs locally and saves normalized camera positions only.

## Optional AI runtimes and model downloads

The optional Voice library uses separately installed [edge-tts](https://github.com/rany2/edge-tts) to access Microsoft's online speech service. The client license does not grant rights to redistribute audio from the service. Check provider terms for the intended use. Offline reference-based synthesis uses [MLX Audio](https://github.com/Blaizzy/mlx-audio), [SoundFile](https://github.com/bastibe/python-soundfile) and [Qwen3-TTS 0.6B Base MLX weights](https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit). Windows uses [Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS) with PyTorch and separate Base weights. Obtain the speaker's permission before using a reference.

EasyShot ships the Pico cascade described above. It does not include Ollama, Qwen weights, a Python interpreter, Whisper weights, NumPy or PyTorch. Users install these separately or request a model download in Studio.

| Component | Upstream terms | How EasyShot uses it |
| --- | --- | --- |
| [Ollama](https://github.com/ollama/ollama/blob/main/LICENSE) | MIT for the open-source runtime | Local HTTP API for model discovery, downloads and inference |
| [qwen2.5:7b](https://ollama.com/library/qwen2.5:7b) and [qwen2.5vl:7b](https://ollama.com/library/qwen2.5vl:7b) | Apache-2.0 for these two tags | Optional text planning and visual analysis |
| [OpenAI Whisper](https://github.com/openai/whisper#license) | MIT for code and model weights | Local speech recognition with a separate Python environment and a base checkpoint |

Model tags can change. Before bundling any model, record its exact digest, verify the license for that artifact and include the applicable license, attribution and NOTICE files. Review the runtime, its dependencies and any conversion tools separately. A model selected from a user's own Ollama installation may have different terms.

For binary releases, provide recipients with the exact [Mediabunny source](https://github.com/Vanilagy/mediabunny/tree/v1.66.8) and any changes to covered files under MPL-2.0. Preserve its notices and tell recipients where to obtain those sources.

The project license does not grant rights to system voices, third-party footage or user media. Check the terms for the specific voice before publishing or monetizing synthesized narration. In particular, review the [Apple software license](https://www.apple.com/legal/sla/) for the installed macOS version. Use a separately cleared voice recording where required.

## Optional OpenCV person matching

The [installer](scripts/setup-identity.py) creates a separate Python environment and downloads four model files from OpenCV Zoo revision `48b10fa505aeb51fbd127fc60a5c660040e823b7`. Neither the Python runtime nor the weights are included in EasyShot packages. The installer and helper check the SHA-256 digest of each file.

| Artifact | Purpose | Upstream license |
| --- | --- | --- |
| face_detection_yunet_2023mar.onnx | Locate faces | [MIT](https://github.com/opencv/opencv_zoo/blob/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet/LICENSE) |
| face_recognition_sface_2021dec.onnx | Compare face features between shots | [Apache-2.0](https://github.com/opencv/opencv_zoo/blob/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface/LICENSE) |
| object_detection_yolox_2022nov.onnx | Locate people for body tracking | [Apache-2.0](https://github.com/opencv/opencv_zoo/blob/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/object_detection_yolox/LICENSE) |
| pose_estimation_mediapipe_2023mar.onnx | Estimate body pose for local person tracking | [Apache-2.0](https://github.com/opencv/opencv_zoo/blob/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/pose_estimation_mediapipe/LICENSE) |

If redistributing the [OpenCV Python wheel](https://pypi.org/project/opencv-python-headless/5.1.0.95/) or weights, review the wheel's embedded third-party components, preserve upstream license texts and applicable notices, and verify the terms for the exact artifacts. Model licensing does not establish permission to process identifiable people or redistribute test footage.

### Narration rights

The default file picker accepts recordings supplied by the editor. Check the speaker release, intended use, territory and redistribution rights before export. EasyShot grants no voice license. Review the terms of the voice provider. The application cannot verify ownership or prevent later sharing of rendered files.
