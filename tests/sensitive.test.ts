import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findSensitive, ocrTextLines, sensitiveRegions } from '../src/shared/sensitive.ts';
import type { OcrTextLine } from '../src/shared/model.ts';

const line = (x: number, y: number, width: number, height: number): OcrTextLine => ({ x, y, width, height, confidence: 92, angle: 0 });
const kinds = (text: string) => findSensitive(text).map(hit => hit.kind);

test('emails, links, phone numbers, cards, ID numbers, credentials and tokens are recognized', () => {
  assert.deepEqual(kinds('联系 admin@example.com 获取帮助'), ['email']);
  assert.deepEqual(kinds('详情见 https://example.com/invite/42。'), ['url']);
  assert.deepEqual(kinds('手机 13800138000'), ['phone']);
  assert.deepEqual(kinds('座机 010-12345678'), ['phone']);
  assert.deepEqual(kinds('国际 +1 4155550132'), ['phone']);
  assert.deepEqual(kinds('卡号 4111 1111 1111 1111'), ['card']);
  assert.deepEqual(kinds('身份证 11010519491231002X'), ['id-card']);
  assert.deepEqual(kinds('password: hunter2'), ['credential']);
  assert.deepEqual(kinds('密码：123456'), ['credential']);
  assert.deepEqual(kinds(`token ${'ghp_'}${'a'.repeat(36)}`), ['token']);
  assert.deepEqual(kinds('AKIAIOSFODNN7EXAMPLE'), ['token']);
  assert.deepEqual(kinds('Authorization: Bearer abc.def-ghi'), ['token']);
  assert.deepEqual(kinds(`sk_live_${'x'.repeat(24)}`), ['token']);
  assert.deepEqual(kinds(['eyJ' + 'a'.repeat(17), 'b'.repeat(27), 'c'.repeat(43)].join('.')), ['token']);
});

test('ordinary numbers, dates, versions and malformed values stay untouched', () => {
  for (const text of ['2026-10-30 发布 1.2.3 版本', '订单号 202610300001', 'hello@world', '卡号 4111 1111 1111 1112', '身份证 110105194912310021', '今天没有敏感信息', '']) {
    assert.deepEqual(findSensitive(text), [], text);
  }
});

test('OCR texts pair with their boxes by index even when Vision trims the joined string', () => {
  const boxes = [line(10, 20, 80, 16), line(10, 40, 80, 16), line(0, 0, 1, 1)];
  assert.deepEqual(ocrTextLines('admin@example.com\n第二行\n', boxes), [
    { x: 10, y: 20, width: 80, height: 16, text: 'admin@example.com' },
    { x: 10, y: 40, width: 80, height: 16, text: '第二行' },
    { x: 0, y: 0, width: 1, height: 1, text: '' },
  ]);
  assert.deepEqual(ocrTextLines('', boxes).map(item => item.text), ['', '', '']);
});

test('matched lines are padded, merged when adjacent and skip clean text', () => {
  assert.deepEqual(sensitiveRegions([
    { ...line(40, 60, 100, 20), text: 'admin@example.com' },
    { ...line(40, 100, 100, 20), text: '今天没有敏感信息' },
  ]), [{ x: 37, y: 57, width: 106, height: 26 }]);
  assert.deepEqual(sensitiveRegions([
    { ...line(10, 10, 50, 10), text: 'admin@example.com' },
    { ...line(12, 21, 50, 10), text: 'password: hunter2' },
  ]), [{ x: 7, y: 7, width: 58, height: 27 }]);
  assert.deepEqual(sensitiveRegions([{ ...line(0, 0, 50, 10), text: '没有任何敏感内容' }]), []);
  assert.throws(() => sensitiveRegions([], -1));
});
