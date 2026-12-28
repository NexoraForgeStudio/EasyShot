import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordingAudioGraph, recordingRenderGraph } from '../electron/recording-render.ts';

const timeline = {
  source: 'master' as const,
  segments: [{ start: 400, end: 900 }, { start: 0, end: 500 }],
  camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
  cursor: { visible: false, clicks: false, size: 20, color: '#ffffff' },
  speed: 2,
  audio: { volume: 0.8, muted: false, fadeIn: 100, fadeOut: 200, noiseReduction: true as const },
};
const input = { source: '/private/master.webm', video: { width: 320, height: 180, fps: 30 }, events: [], timeline };

test('audio export cuts, reorders and paces the original track before volume and fades', () => {
  const result = recordingAudioGraph(input);
  assert.equal(result.seconds, 0.5);
  assert.match(result.graph, /atrim=start=0\.4:end=0\.9,asetpts=PTS-STARTPTS/);
  assert.match(result.graph, /atrim=start=0:end=0\.5,asetpts=PTS-STARTPTS/);
  assert.match(result.graph, /concat=n=2:v=0:a=1/);
  assert.match(result.graph, /atempo=2/);
  assert.match(result.graph, /afftdn=nr=60:nf=-25/);
  assert.match(result.graph, /volume=0\.8/);
  assert.match(result.graph, /afade=t=in:st=0:d=0\.1/);
  assert.match(result.graph, /afade=t=out:st=0\.3:d=0\.2/);
  assert.match(result.graph, /\[audio\]aresample=48000,[^\n]+\[out\]/);
});

test('local music is trimmed, delayed, faded and merged in the exported audio', () => {
  const result = recordingAudioGraph({ ...input, music: '/private/music.wav', timeline: { ...timeline, speed: 1,
    audio: { ...timeline.audio, music: { asset: { bytes: 4, sha256: '0'.repeat(64), durationMs: 1200, name: 'tone.wav' },
      volume: 1.25, start: 200, offset: 100, fadeIn: 100, fadeOut: 100 } } } });
  assert.match(result.graph, /adelay=200:all=1/);
  assert.match(result.graph, /amix=inputs=2:duration=first:normalize=0/);
  assert.match(result.graph, /volume=1\.25/);
  assert.equal(result.inputs, 2);
});

test('audio graph refuses no-source input and unsupported output-independent state', () => {
  assert.throws(() => recordingAudioGraph({ ...input, source: undefined }), /音频导出/);
  assert.throws(() => recordingAudioGraph({ ...input, members: [{ source: '/a.webm', durationMs: 100, video: input.video }] }), /合并录屏/);
});

const voiceover = { asset: { bytes: 4, sha256: '1'.repeat(64), durationMs: 900, name: '旁白.wav' },
  volume: 1, start: 300, offset: 100, fadeIn: 0, fadeOut: 100 };

test('a voiceover is trimmed, delayed and mixed on its own track beside the music', () => {
  const result = recordingAudioGraph({ ...input, voiceover: '/private/voice.wav', timeline: { ...timeline, speed: 1,
    audio: { ...timeline.audio, voiceover } } });
  assert.match(result.graph, /\[1:a:0\]atrim=start=0\.1:end=0\.8/);
  assert.match(result.graph, /adelay=300:all=1/);
  assert.match(result.graph, /amix=inputs=2:duration=first:normalize=0/);
  assert.equal(result.inputs, 2);

  const both = recordingAudioGraph({ ...input, music: '/private/music.wav', voiceover: '/private/voice.wav', timeline: { ...timeline, speed: 1,
    audio: { ...timeline.audio, music: { asset: { bytes: 4, sha256: '0'.repeat(64), durationMs: 1200, name: 'tone.wav' },
      volume: 1.25, start: 200, offset: 100, fadeIn: 100, fadeOut: 100 }, voiceover } } });
  assert.match(both.graph, /\[1:a:0\]atrim[^\n]+\[music\]/);
  assert.match(both.graph, /\[2:a:0\]atrim[^\n]+\[voiceover\]/);
  assert.match(both.graph, /\[originalAudio\]\[music\]\[voiceover\]amix=inputs=3:duration=first:normalize=0/);
  assert.equal(both.inputs, 3);

  assert.throws(() => recordingAudioGraph({ ...input, timeline: { ...timeline, speed: 1, audio: { ...timeline.audio, voiceover } } }), /音频导出缺少旁白素材/);
  assert.throws(() => recordingAudioGraph({ ...input, voiceover: '/private/voice.wav', timeline: { ...timeline, speed: 1,
    audio: { ...timeline.audio, voiceover: { ...voiceover, start: 1000 } } } }), /旁白没有可导出的有效范围/);
});

test('the video render graph slots the voiceover between music and cursor atlases', () => {
  const base = { source: 'master' as const, segments: [{ start: 0, end: 4000 }],
    camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
    cursor: { visible: true, clicks: true, size: 20, color: '#ffffff' } };
  const music = { asset: { bytes: 4, sha256: '0'.repeat(64), durationMs: 5000, name: 'tone.wav' }, volume: 1, start: 0, offset: 0, fadeIn: 0, fadeOut: 0 };
  const graph = recordingRenderGraph({ width: 320, height: 200, fps: 30 }, [], { ...base,
    audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, music, voiceover } }, true);
  assert.match(graph.graph, /\[1:a:0\]atrim[^\n]+\[music\]/);
  assert.match(graph.graph, /\[2:a:0\]atrim[^\n]+\[voiceover\]/);
  assert.match(graph.graph, /amix=inputs=3:duration=first:normalize=0/);
  const solo = recordingRenderGraph({ width: 320, height: 200, fps: 30 }, [], { ...base,
    audio: { volume: 1, muted: false, fadeIn: 0, fadeOut: 0, voiceover } }, true);
  assert.match(solo.graph, /\[1:a:0\]atrim[^\n]+\[voiceover\]/);
  assert.match(solo.graph, /amix=inputs=2:duration=first:normalize=0/);
});
