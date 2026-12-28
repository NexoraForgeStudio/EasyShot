# Speech editing and camera design

## Source and output time

Keep Whisper timestamps in integer source milliseconds. Select a recognized word when its midpoint falls in a retained clip. Group words inside each clip, map boundaries through interval speed, then assemble in playback order. The output caption stays editable as text. Hand-authored titles and external audio keep their output positions. Review them after shortening the main track.

A transcript cut removes source time. Changing the spelling of a line changes only its displayed caption. Exact quote deletion ignores case, spaces and punctuation. If two passages match, use the manual sentence controls. Whisper estimates boundaries, so listen to the cut before saving. Regenerating from audio can overwrite corrected automatic captions.

## Planning and validation

EasyShot plans edits using the original word timestamps. Retranscribing replaces those timestamps, so review manually corrected boundaries after generating new captions.

The desktop editor and MCP share a typed transcription result. The local transcription process limits its output and works from a managed source file. A speed change can shift media time even when clip IDs stay the same. EasyShot rejects a stale edit plan and recomputes it from the latest revision.

## Verification

Use a blue 640×360 MP4 narrated with “Welcome to the video editor. This is a simple test. We can edit this recording together.” Set EASYSHOT_SPEECH_FIXTURE to its absolute path and run the studio-speech and mcp Playwright specs after building. The manual branch edits and removes a line. With EASYSHOT_TEST_MODEL set to qwen2.5:7b and local Ollama running, the model branch requests the combined edit, manually corrects the first caption, renders, saves, exports and decodes an MP4. MCP verifies that the saved timeline matches the proposed timeline and exercises undo.
