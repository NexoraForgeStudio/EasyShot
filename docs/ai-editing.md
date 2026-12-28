# AI editing and automation

## In-editor assistant

Open a recording and click the sparkle in the header. Try a shortcut or start Ollama locally at `127.0.0.1:11434` with an installed model that supports structured outputs. Select the model and describe an edit, for example "Speed up the whole video to 1.5× and mute the original audio." EasyShot sends the instruction and a fixed action schema to the local service. Follow-ups include the last few instructions and a draft summary. The eye and director buttons, and prompts that trigger the director (such as “make a trailer”), send sampled JPEG frames in batches of up to six and the prompt to local Ollama. Multi-source analysis samples retained sources across time windows. The director can consider up to 32 candidates, with the budget increasing for longer material. The director also uses the resulting shot descriptions. EasyShot filters out models tagged as cloud or reported as remote by Ollama. A local endpoint can still forward data. For confidential footage, use a trusted offline runtime and disable network access. Prompts and sampled frames may contain private information.

**Optional services.** Models distinguishes cached Qwen manifests from models verified by a running server. Start Ollama runs a detected installation on loopback until EasyShot quits. Existing servers stay under your control.

In Models, expand Edit instructions API and enter a trusted OpenAI-compatible base URL ending in `/v1`, model ID and optional API key. Save for this session and explicitly select the API in chat. The provider must accept `/chat/completions` with JSON object output. This sends instructions and draft context to that provider, including recent requests that may contain quoted text. There is no automatic cloud fallback. Frame analysis and transcription stay local.

In Voice, use Import audio for an authorized recording. Under Other speech services, choose a local OpenAI-compatible `/v1/audio/speech` server (WAV), Azure Speech (region, voice name and key), or Volcengine v1 (App ID, cluster, voice ID and access token). Cloud speech sends the script to that provider and may incur charges. Only use voices you have rights to use. The separate Voice library offers reference-based cloning without training.

### Audio source for captions and pauses

When a voiceover or music track is present, select the audio source in AI Edit or Audio. The two panels share the selection. When the video has no original audio, the editor prefers the voiceover. Whisper analyzes one track at a time. For added tracks, pause trimming preserves the lead-in and tail, cuts gaps between speech, and shifts the video, audio and captions together. Turn off repeat before trimming to an added track. Original-audio trimming continues to cut the main video only.

### Voice library

In Voice → Voice library, choose Edge TTS, a language and region, a matching voice and a rate from 0.5× to 2×. Preview plays a temporary sample. Dub captions creates one editable part per speech caption and replaces the current voiceover. It ignores ordinary titles, preserves gaps, pads short lines and accelerates long ones to fit. If cues overlap or a line would require more than 4×, edit the cue first. The current limit is 64 non-overlapping cues of at least 100 ms, with up to 300 characters per cue. Regenerate after changing captions.

AI Edit also recognizes “Preview voice Aria”, “Dub subtitles with Aria, voice speed 1.1”, “Voice speed 1.2”, “Open voice library” and “Preview voice clone”. Select an authorized recording and enter the exact reference transcript before requesting a clone. The reference is held for this app session, shared across open projects, and cleared with Clear recording. Generation uses a private temporary directory. The rendered voiceover is stored in the project. Edge sends scripts online via an unofficial client and can become unavailable. It requires no key today. Offline cloning uses MLX on Apple silicon and PyTorch on Windows. Install the runtime and weights outside the application.

To provision these optional dependencies on another Apple silicon Mac with uv installed, run

```sh
D="$HOME/.local/share/easyshot/voice"
uv venv --allow-existing --python 3.12 "$D"
uv pip install --python "$D/bin/python" edge-tts==7.4.3
# Optional offline voice cloning
uv pip install --python "$D/bin/python" mlx-audio==0.6.13 soundfile
"$D/bin/hf" download mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit --revision 0d6bb6fe33f92d47a507e23b9148940e8366ab5b --local-dir "$D/qwen"
```

For Windows x64, install uv and SoX (on PATH), then run the following in PowerShell. Only the first three commands are needed for Edge. Restart the application after updating PATH. Install matching CUDA builds of torch and torchaudio for NVIDIA acceleration, or use CPU inference.

```powershell
$D = Join-Path $env:LOCALAPPDATA 'EasyShot\voice'
uv venv --allow-existing --python 3.12 "$D"
uv pip install --python "$D\Scripts\python.exe" edge-tts==7.4.3
uv pip install --python "$D\Scripts\python.exe" qwen-tts==0.1.1 soundfile torch==2.8.0 torchaudio==2.8.0
& "$D\Scripts\hf.exe" download Qwen/Qwen3-TTS-12Hz-0.6B-Base --local-dir "$D\qwen-torch"
```

For Intel Macs, use the macOS environment path and bin directory with the PyTorch model in `qwen-torch`. Availability depends on compatible PyTorch wheels.

Use a clean 2–30 second WAV file (up to 12 MB) with one speaker. The model runs locally with Hugging Face offline mode enabled. Only use recordings and voices you have permission to reproduce. Generated audio replaces the single voiceover track and can be undone.

The chip button lists installed models. Download missing Qwen2.5 7B or Qwen2.5-VL 7B weights via Ollama, or Whisper base from the OpenAI model host. Downloads require network access. EasyShot verifies the Whisper file against its published SHA-256 digest. Install Ollama and the Whisper Python environment separately. Review the [model licenses and narration rights](../THIRD_PARTY.md#optional-ai-runtimes-and-model-downloads) before distributing media or packaging models.

Select up to 16 originals from the multi-clip disclosure or begin a brief with “Use all clips” to include eligible library recordings and imported videos. Sending with multiple sources creates a merged project referencing the original media. Member edits stay in their individual projects. For a forward timeline, try “Make a 6 second trailer featuring the blue product.” Use the slate button to direct a brief in any language. Preview the selected shots and review cuts before saving. Sampling can miss short actions. Requested durations are upper bounds and the editor cannot create footage outside the source. Reordering picture also reorders original audio. Text and captions follow retained clips at their playback speed. Fragments shorter than 100 ms are omitted. Other overlays and added audio remain on the output clock, so review their timing.

“Find a blue car” ranks sampled frames for seeking. “Soft cinematic film look” applies grading and picture and sound fades. Try “Use all clips to make an 8 second trailer with a soundtrack and narration "Morning arrives."” Use straight double quotes or Chinese quotation marks around the exact narration. Without a script, the assistant uses short scene descriptions. Merged projects support reordered cuts, subject-centered zooms, local music and voiceovers. The built-in instrumental loops with fades and lowers under narration. When Studio proposes narration, review the script and choose **Import cleared audio** to add a WAV, MP3 or M4A recording. For publication or business use, supply your own recording or obtain the necessary rights. Existing projects may contain previously generated narration. Replace that track before sharing if you lack the required rights.

Try “Make a six-second story in three shots. Start on a street, cut to a man at a computer and end on desk toys. Track the person, cut to the beat and add the voiceover “The story begins on the road.” Leave out text.”. The storyboard disclosure shows the planned opening, development and ending. Search reuses up to 1,024 in-memory scene descriptions keyed by model and sampled image digest until the app exits. A new query reranks candidates. Search results can vary with the vision model.

“Track the person” runs the [Pico face detector](https://github.com/nenadmarkus/pico) locally on sampled frames and saves a smoothed camera path. It works best on a single visible frontal face. It does not identify people and may lose the subject through occlusion or switch between faces. “Beat sync” estimates a steady pulse from up to 121 seconds per music offset, using existing project music or the built-in score. Internal cuts move toward beats within 450 ms when footage permits. Weak or changing rhythms can produce missed or inaccurate matches.

Try “Make a nine-second cinematic sequence in chronological order. Use three shots, track both people and cut to the beat. Leave out text.” The chronological planner balances coverage, subject position and visual change across shots. An explicit flashback keeps the proposed non-linear order. Use “group tracking” for a wider group frame. “follow the protagonist on the right” locks onto the initially selected side. Tracking associates up to eight detections per sample by movement and coarse color patches. Appearance samples stay in memory for the edit. Only camera coordinates persist. Similar clothing, strong lighting changes, small faces or long occlusions can cause mismatches or missed tracks.

“cinematic edit” requests a visual assessment of framing, light, subject separation, shot scale and crop risk. Hover a thumbnail for its estimated score. The planner also penalizes clipped or flat images. “aesthetic review” critiques three samples of the rendered sequence. These are subjective model suggestions, not objective quality measurements.

**Person matching and privacy.** Each advanced tracking request asks for permission before running the local matching helper. Cancel is the default. Only analyze footage you are authorized to process and obtain consent where required. The helper compares face or body features in memory and returns camera coordinates. A project can retain those coordinates and the source media. Deleting a project does not remove independent exports or backups. The separate director and visual analysis tools may already have sent sampled frames to your configured Ollama service. Do not use matches to identify people or make consequential decisions.

For optional identity lock run `python3 scripts/setup-identity.py` once. It installs isolated OpenCV and downloads checksum-pinned [OpenCV Zoo](https://github.com/opencv/opencv_zoo) YuNet, SFace, YOLOX and MediaPipe Pose models. Use “Follow the same person through a change of clothes” to match the first visible lead across retained cuts. “Follow the person on the left from behind as people cross” follows the initially leftmost person using motion and a persistent appearance reference for the head, shirt and lower body. After a cut the tracker requires a clear lead over other candidates and consecutive observations. “Follow the same person from behind and through outfit changes” links a visible face to its body and refreshes the appearance reference after an unambiguous face match. A cut with no convincing match can stay wide. Use footage you have permission to process. Face features remain in a local helper for one request and are never written to the project. No names are inferred. Ambiguous faces, small profiles and long occlusions may prevent a match. For “Follow the person on the right from behind through outfit changes”, rerun setup to enable the optional pose model. It compares shoulder, torso, hip and upper arm proportions across several detections and can recover earlier points of an isolated track after a cut. It requires some appearance overlap. This is framing assistance, not reliable identification. Missing weights leave the older body tracker active.

Use “Make a nine-second chronological sequence in three shots. Follow the same person through outfit changes, compare alternative cuts and sync to the beat. Leave out text.” or add “best cut” to a brief. With multiple selected shots the editor reviews the first render, then tries up to two distinct alternate timings. It adjusts emphasis and reframing from the review while retaining the shot sequence, generated soundtrack and beat constraints. Each eligible candidate is rendered and checked separately. Composition contributes 45% and visual coherence 55% before defect penalties. New black frames, freezes, extra timing gaps, additional warnings or a duration change over 40 ms block promotion. The check mark identifies the chosen draft. Ties favor the earlier version. “single cut” disables this pass.

Ask for “Create different stories from the same footage. Use three shots in nine seconds and cut to the beat.” or “story variants” to open up story structure. With three or more usable shots the director starts chronologically, then uses the last review to propose an outcome-first cut and an in-medias-res cut. Source IDs are constrained to indexed footage. The model can replace a supporting scene and writes new beat lines. Explicitly quoted narration stays fixed. Suggested narration follows the new outline. Each imported recording requires a separate choice. The story comparison uses 40% narrative progression, 35% visual coherence and 25% composition before defect penalties. These weights are editorial defaults, not calibrated probabilities. A reordering keeps the original source-time lead anchor. Only verified renders appear under the storyboard. Play any version there before applying the winner. Explicit chronological requests keep their original order. Review model-generated language for unsupported associations before publication.

For videos at least three minutes long, try “Create story variants with 6 shots in 24 seconds.” The director samples up to 32 moments, compares three ordered frames per moment and groups usable scenes into chapters. Each line is checked against its own shot. A gesture alone cannot establish a sound, motive or emotion. Expand the storyboard to compare the cuts. Verify actions and claims against the source before recording narration. A high score cannot establish that the script is accurate. See the [full-film test and its limitations](feature-audit.md#full-story-desktop-check).

Single imported videos can run up to three hours within the 1 GiB file limit. Recording and merge limits remain unchanged. See [feature-length checks](feature-audit.md) for the sampling budget and test inputs.

“Review cut” renders a temporary MP4. The director does this automatically. The local decoder analyzes a 64 × 36 thumbnail of every output frame for black frames and freezes. Audio packet timestamps are checked against video boundaries, with warnings above 80 ms and for discontinuities. Rendering aligns source audio to the video clock and resamples timestamps before cutting. These checks cannot infer lip sync or detect every offset baked into the content. Story reconstruction with three to eight shots uses a blind visual review of the beginning, middle and end of every shot, with separate ratings for each transition. For other cuts the visual model separately reviews three frames near 20%, 50% and 80%, adjusted to include opening, middle and ending shots. Text warnings apply to editor layers. Exposure, invisible footage and generated-caption fixes are checked in one additional render. Treat warnings as suggestions and preview intentional fades and still shots.

For repeatable camera footage tests, install system FFmpeg and FFprobe, run the app build, start Ollama with Qwen2.5-VL 7B installed, and supply a local copy of [OpenCV's vtest.avi](https://github.com/opencv/opencv/blob/master/samples/data/vtest.avi). The script repeats the 79.5 second street sequence once for the long test, extracts two separate clips for the mix, and adds a single black frame, flash and delayed audio marker for synchronization testing.

```sh
dir=$(node scripts/studio-fixtures.mjs /path/to/vtest.avi)
EASYSHOT_LONG_FIXTURE="$dir/long.mp4" EASYSHOT_MIX_DIR="$dir" EASYSHOT_AUDIT_FIXTURE="$dir/sync.mp4" npx playwright test studio-long.spec.ts studio-mix.spec.ts studio-audit.spec.ts
```

For the four-scene sequence, also supply [Dudek](https://github.com/opencv/opencv_extra/tree/4.x/testdata/cv/tracking/dudek/data) and [1920x1080.avi](https://github.com/opencv/opencv_extra/tree/4.x/testdata/cv/video) from OpenCV Extra. The combined export test needs an installed Chinese speech voice.

```sh
dir=$(node scripts/studio-fixtures.mjs /path/to/vtest.avi /path/to/dudek.webm /path/to/1920x1080.avi)
EASYSHOT_SCENES="$dir/scenes.mp4" EASYSHOT_PERSON="$dir/person.mp4" npx playwright test studio-scenes.spec.ts studio-story.spec.ts studio-track.spec.ts studio-beats.spec.ts
```

The 144-second cast test uses [Intel sample-videos](https://github.com/intel-iot-devkit/sample-videos) by Intel ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) and the OpenCV street clip. It trims and scales silent excerpts, then mirrors the final two-person scene to test reacquisition after a position swap. The crossing unit test uses simulated trajectories.

```sh
node scripts/studio-cast-fixture.mjs head-pose-face-detection-female-and-male.mp4 face-demographics-walking-and-pause.mp4 street.mp4 /tmp/cast.mp4
EASYSHOT_CAST=/tmp/cast.mp4 node --test tests/studio-cast.test.ts tests/studio-continuity.test.ts
EASYSHOT_CAST=/tmp/cast.mp4 npx playwright test studio-cinema.spec.ts
```

For unmirrored tests, use the public domain US weekly addresses [June 6, 2009](https://commons.wikimedia.org/wiki/File:2009-06-06_President_Obama%27s_Weekly_Address.ogv) and [August 20, 2011](https://commons.wikimedia.org/wiki/File:2011-08-20_President_Obama%27s_Weekly_Address.ogv), [Intel sample-videos](https://github.com/intel-iot-devkit/sample-videos) (Intel, CC BY 4.0) and [OpenCV Extra faceocc2](https://github.com/opencv/opencv_extra/tree/4.x/testdata/cv/tracking/faceocc2/data). The fixture trims and scales silent clips without mirroring or changing motion.

```sh
node scripts/studio-identity-fixture.mjs suit.ogv store-aisle-detection.mp4 faceocc2.webm face-demographics-walking-and-pause.mp4 shirt.ogv /tmp/genuine.mp4
EASYSHOT_GENUINE=/tmp/genuine.mp4 npx playwright test studio-identity.spec.ts studio-contest.spec.ts studio-plot.spec.ts
```

Review the proposed actions and duration, preview the result, then apply. The batch is one undo step and stays in the draft until saved. The assistant supports global speed, original audio mute and unmute, reverse playback, silence cuts, click zooms, music ducking and a caption at the playhead. The assistant cannot execute shell commands, save or export on its own. Shortcuts work without a model.

## External automation

The optional local automation API and MCP server stay off unless you set `EASYSHOT_API_TOKEN`. When enabled, they listen on `127.0.0.1` on port `4319` by default. Set `EASYSHOT_API_PORT` to change the port. Treat the bearer token as a password. Only share it with trusted local clients, which can access capture and recording tools and modify projects.

For AI video editing, connect a trusted MCP client to `http://127.0.0.1:4319/mcp` with bearer authentication. Use `easyshot.recording.list` and `easyshot.recording.get` to read the saved revision. Unsaved editor drafts stay local to the editor.

For recordings with audio, call `easyshot.recording.analyze` with `id` and `revision`. Poll `easyshot.job.get` with the returned job ID. The result contains `silence` candidates for `ranges.remove` and `activity` intervals for `music.duck`. Detection measures signal level, so background sounds also count as activity.

Call `easyshot.recording.plan` with the project ID, revision and an ordered list of operations. For example, these operations remove a pause from the source and add a caption to the result.

```json
[
  { "type": "ranges.remove", "ranges": [{ "start": 1200, "end": 1800 }] },
  { "type": "caption.add", "id": "intro", "text": "Welcome", "start": 0, "end": 1000 }
]
```

Times are in milliseconds. Cuts use source time and leave overlays at their existing output times. The plan returns a summary and a draft timeline for `easyshot.recording.export`. To save, pass the same arguments to `easyshot.recording.edit`. Use the returned revision and project ID with `easyshot.recording.undo` to revert the latest MCP edit. Undo lasts until the next change or app restart and covers the eight most recently edited projects.

## Local speech captions

Install [OpenAI Whisper](https://github.com/openai/whisper) in a dedicated Python environment. For example, with uv on macOS:

```sh
uv venv --python 3.12 ~/.local/share/easyshot/whisper
uv pip install --python ~/.local/share/easyshot/whisper/bin/python openai-whisper==20250625
~/.local/share/easyshot/whisper/bin/python -c "import whisper; whisper.load_model('base')"
```

The last command downloads the multilingual base weights. Override the interpreter and model paths with `EASYSHOT_WHISPER_PYTHON` and `EASYSHOT_WHISPER_MODEL` (trusted local .pt file). The default Windows interpreter is `~/.local/share/easyshot/whisper/Scripts/python.exe`. The app transcribes the original audio locally and removes the temporary WAV. Select Subtitles in AI edit or call `easyshot.recording.transcribe` with id and revision. Regenerating replaces automatic captions. The current limit is 64 text layers including manual titles. Use a single recording with speech.

## Editing speech and camera moves

In AI edit, choose Subtitles. Click a timestamp to seek, edit a line to correct spelling or toggle its trash icon to remove the corresponding source interval. Review the duration, preview and apply together. Removing a sentence changes the main track and regenerates automatic captions. Manual titles and external audio remain on their original output clock. If a layer exceeds the new length, shorten it before applying. A repeated source interval changes on every repeat.

For example, ask a local model to “Remove the spoken words ‘this is a simple test’, generate subtitles and add smart camera moves.” Quote matching ignores punctuation and case and requires a unique sequence of recognized words. Check the proposed actions before applying, since models can miss instructions. Unmatched or ambiguous quotes require manual selection.

Smart camera groups clicks, follows widely separated targets and uses a gentle centred push for takes without clicks. It does not detect faces or subjects. Existing zooms take priority. The MCP operation is `camera.smart`. For transcript editing via MCP, call `easyshot.recording.transcribe` with `id`, `revision`, optional `removeQuotes` (a list of spoken phrases) and `smartCamera: true`. Review the job result and send its `operations` to `easyshot.recording.edit` with the same ID and revision. Projects containing smart moves use version 40.
