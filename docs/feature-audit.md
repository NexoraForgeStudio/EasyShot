# Real footage checks

## Body tracking

Run only with footage you are allowed to process. The desktop workflow retains its local matching consent dialog. The following offline regression uses the optional tracking environment directly.

- `EASYSHOT_GENUINE` is the existing 145-second identity fixture from `tests/e2e/studio-identity.spec.ts`. This check uses the Intel aisle crossing at 35–46 seconds and an unrelated corridor at 105–108 seconds.
- `EASYSHOT_COAT` uses the [CDC recording on Commons](https://commons.wikimedia.org/wiki/File:How_to_Safely_Put_on_PPE,_Selected_Equipment-_N95_and_Gown.webm), transcoded from the original with FFmpeg using `-an -vf fps=6,scale=640:-2 -preset ultrafast` to MP4. Keep the original clock. At 366–380 seconds a single person puts on an outer layer. The shot includes frontal views. The regression disables face matching. Neither test is evidence for a person simultaneously turning away, changing all clothes and reappearing after a cut.

Run `~/.local/share/easyshot/identity/bin/python tests/identity-footage.py` with both variables set. The two-way optical flow check only bridges adjacent observations with a unique body, stable head-region features and consistent geometry. It cannot replace the original appearance reference. It deliberately abstains on ambiguous crossings and does not transfer a new outfit to other shots.

## Full-story desktop check

[The Great Train Robbery (Edwin S. Porter, 1903)](https://commons.wikimedia.org/wiki/File:The_Great_Train_Robbery_(1903).webm) is a public-domain live-action silent short. The test uses all 807.708 seconds of the Wikimedia 480p VP9 transcode with no audio, converted to H.264 using `-an -vf fps=24 -c:v libx264 -preset veryfast -pix_fmt yuv420p`. Keep the entire introduction and ending. The fixture and renders are not bundled.

With local Ollama models `qwen2.5vl:7b` and `qwen2.5:7b` installed, run the following from the project root. Use an existing output directory.

```sh
npm run build
EASYSHOT_PORTER=/tmp/porter.mp4 EASYSHOT_CAPTURE_DIR=/tmp npx playwright test studio-feature.spec.ts
```

The request contains neither the film title nor plot information. The recorder imports the real source, requests six shots in 24 seconds, renders and audits three alternatives, previews each and exports the automatic choice. Compare the script and renders to an independent 15-second contact sheet. Source time ranges establish coverage only. They do not establish that a caption or a proposed causal link is true.

For unrestricted reconstruction requests on projects of at least three minutes, the director indexes up to 32 observations, skips recognized title cards and builds an outline before selecting chapter beats. The selected local vision model handles image observations and review. When installed locally, qwen2.5:7b writes the treatment and recuts. Otherwise the selected model handles writing too. Explicit order and restricted selection bypass the long-film planner. The interface still uses the existing AI prompt and expandable storyboard. No automatic publication or new external inference service is involved.

The visual critic receives representative frames, not the entire motion or sound. A separate technical pass scans the rendered frames. A score is an internal comparison signal. It cannot certify dramatic quality, factual accuracy or generalization to a feature-length movie.

Check that the edit covers the ending, avoids unrelated title cards and supports each narrated claim with visible evidence. Review tied alternatives manually.

## Silent action checks

The event index sends three time-ordered samples in one image to local vision, within the retained interval and before the next selected moment. The three samples cover at most three seconds. Search thumbnails and the final review use their original sampling paths. The writer sees only the matching caption during the final check. For same-language copy, a line must preserve whole consecutive clauses or fall back to the visible description. Translations and initial observations may still be wrong.

The fixture check inspects the index around 405 seconds even if that moment is omitted from the edit. Compare the body positions with the source. Reject claims about audible cheering or intentions. Inspect all three scripts and exports separately. The ranking formula is unchanged.

## Feature-length footage

Use the [public-domain film The General (1926)](https://commons.wikimedia.org/wiki/File:The_General_(1926).webm), Wikimedia Commons 360p VP9 transcode. The 480 × 360 source is silent. Check that the video is approximately 4,552 seconds long. Do not trim titles, reorder scenes or mirror the image. The first conversion retains the original clock at 23 fps. The second is an optional full-duration proxy to reduce decoding work.

```sh
ffmpeg -i general.webm -an -c:v libx264 -preset veryfast -g 24 -pix_fmt yuv420p general.mp4
ffmpeg -i general.mp4 -an -vf "fps=12,scale=320:240" -g 12 -preset ultrafast -crf 21 general-proxy.mp4
npm run build
mkdir -p /tmp/general-results
EASYSHOT_GENERAL="$PWD/general-proxy.mp4" EASYSHOT_CAPTURE_DIR=/tmp/general-results npx playwright test studio-feature.spec.ts
EASYSHOT_GENERAL_ORIGINAL="$PWD/general.mp4" ~/.local/share/easyshot/identity/bin/python tests/identity-feature.py
```

The long-film workflow scores sustained motion within 160 candidate intervals on a single continuous timeline. A maximum of 32 strips reaches the visual model. In a broad reconstruction with 18 or more usable observations the text model builds three act cards, each constrained to local shot IDs, then a global treatment. Each selected clip begins at the measured take instead of including an earlier unsampled lead-in. A long film can still contain entire subplots outside this budget. Manually compare the resulting edit with a one-minute contact sheet of the complete source.

The blind judge gets the original brief plus three rendered frames per shot for three to eight shots. Each row is one shot in time order. The judge rates framing and narrative progression per row and connection per adjacent pair. Their means feed the existing weights and safety checks. Version names and script lines are excluded. An unresolved tie keeps the first eligible version. These scores are not calibrated against human viewers.

In the pose regression, the initial right-hand subject enters the office in a dark jacket at 341.325 s. The later clip begins at 4,261.675 s, with a light uniform viewed from behind. The tracking mode uses no face branch. Two other excerpts check that the camera stays wide. This small test was used during development. It is not an independent identity benchmark or proof that the method works for all subjects.

### Rechecking the rendered cuts

For a story review, the visual model judges the rendered rows with the original brief. A separate local qwen2.5:7b pass, when available, receives only the selected source observations in playback order. It rates continuity of the subject, progression and payoff. The mean of those ratings and the visual progression score contribute equally to storytelling. Technical warnings and eligibility gates still apply. A tie between eligible candidates triggers a side-by-side comparison of the rendered contact sheets. Swapping the two sides must yield the same preference to change the choice. This does not alter the scores.

Run `EASYSHOT_SHEETS=/path/to/sheets EASYSHOT_OBSERVATIONS=/path/to/observations.json npx playwright test studio-comparison.spec.ts` to check the review and writing IPCs. Use three JPEG files named sheet0.jpg through sheet2.jpg with one row per shot, three frames per row and a JSON array with three matching arrays of source captions. These inputs come from the actual renders and the source index. The replay is independent of the full import test. JPEG quality and sampling offsets can affect model judgments.

Use “AI 编剧，重构成一部 24 秒的大片，六个镜头，音乐卡点” to enable creative copy. The draft uses a motif, question, turn and echo. A second pass checks each line against the corresponding observation. Rejected lines can fall back to literal fragments. A repeated verb can supply a parallel opening and ending. Some ambiguous object names are generalized in these parallel lines. This is a language heuristic. It does not correct the underlying recognition error. For strict extraction request “严格纪实”.
