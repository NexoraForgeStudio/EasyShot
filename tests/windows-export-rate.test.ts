import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateWindowsExportRate, selectWindowsExportRate } from '../electron/windows-export-rate.ts';

test('Windows export preserves valid fractional rates and rejects Chrome 1000 fps estimates', () => {
  assert.equal(selectWindowsExportRate({ avg_frame_rate: '30000/1001', r_frame_rate: '1000/1' }), '30000/1001');
  assert.equal(selectWindowsExportRate({ avg_frame_rate: '0/0', r_frame_rate: '60/1' }), '60/1');
  for (const value of [null, {}, { r_frame_rate: '1000/1' }, { avg_frame_rate: '1/0' }, { avg_frame_rate: 'NaN' }]) {
    assert.equal(selectWindowsExportRate(value), undefined);
  }
});

test('Windows variable-rate export estimates supported capture rates from bounded millisecond timestamps', () => {
  for (const fps of [15, 30, 60]) {
    const frames = Array.from({ length: 40 }, (_, index) => ({ best_effort_timestamp_time: String(Math.round(index * 1000 / fps) / 1000) }));
    assert.equal(estimateWindowsExportRate(frames), String(fps));
  }
  assert.equal(estimateWindowsExportRate([{ best_effort_timestamp_time: '0' }, { best_effort_timestamp_time: '.033' },
    { best_effort_timestamp_time: '2' }, { best_effort_timestamp_time: '2.033' }]), '30');
  assert.equal(estimateWindowsExportRate([]), '30');
  assert.equal(estimateWindowsExportRate([{ best_effort_timestamp_time: 'invalid' }]), '30');
});
