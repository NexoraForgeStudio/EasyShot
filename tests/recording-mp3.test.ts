import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runEngine } from './fixtures/media-engine.ts';

test('the bundled LGPL converter contains an MP3 encoder and MP3 muxer', async () => {
  assert.match(await runEngine(['-encoders']), /\blibmp3lame\b/);
  assert.match(await runEngine(['-muxers']), /^\s*E\s+mp3\s+/m);
  const recipe = await readFile('scripts/build-ffmpeg.mjs', 'utf8');
  assert.match(recipe, /enable-libmp3lame/);
  assert.match(recipe, /enable-encoder=[^\n]*libmp3lame/);
  assert.match(recipe, /enable-muxer=[^\n]*mp3/);
  const check = await import('../scripts/check-ffmpeg.mjs');
  assert.equal(typeof check.checkMp3Encoding, 'function');
});
