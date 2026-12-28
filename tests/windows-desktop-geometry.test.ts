import assert from 'node:assert/strict';
import test from 'node:test';
import { isNativeId, mapNativeDesktopRect, matchNativeDisplay, parseNativeDisplays, validateNativeRect } from '../electron/native-platform.ts';
import { ScrollInput } from '../electron/scroll-input.ts';

test('native display and window IDs retain unsigned 64-bit handles but reject invalid IPC identifiers', async () => {
  for (const id of ['1', '4294967296', '18446744073709551615']) assert.equal(isNativeId(id), true);
  for (const id of [null, 1, '', '0', '01', '-1', '1.5', '1e3', '18446744073709551616', '123;exit']) {
    assert.equal(isNativeId(id), false);
  }
  const input = new ScrollInput('not-a-helper');
  for (const id of ['0', '123;exit', '18446744073709551616']) {
    await assert.rejects(input.focus(id), /无效/);
    await assert.rejects(input.bounds(id), /无效/);
  }
});

test('native monitor lists validate count, unique IDs and finite bounded physical geometry', () => {
  const valid = { id: '4294967296', bounds: { x: -2560, y: -180, width: 2560, height: 1440 } };
  assert.deepEqual(parseNativeDisplays([valid]), [valid]);
  for (const invalid of [null, [], Array.from({ length: 17 }, () => valid), [valid, valid],
    [{ ...valid, id: '18446744073709551616' }], [{ ...valid, bounds: { ...valid.bounds, width: 0 } }],
    [{ ...valid, bounds: { ...valid.bounds, x: Infinity } }], [{ ...valid, bounds: { ...valid.bounds, y: 2_000_000 } }]]) {
    assert.throws(() => parseNativeDisplays(invalid), /原生/);
  }
});

test('mixed 100/125/150 percent displays match native physical bounds, not globally scaled DIP origins', () => {
  const layouts = [
    { id: '1', dip: { x: 0, y: 0, width: 1920, height: 1080 }, physical: { x: 0, y: 0, width: 1920, height: 1080 } },
    { id: '2', dip: { x: -2048, y: -120, width: 2048, height: 1152 }, physical: { x: -2560, y: -150, width: 2560, height: 1440 } },
    { id: '3', dip: { x: 1920, y: 100, width: 1706, height: 960 }, physical: { x: 1920, y: 150, width: 2560, height: 1440 } },
  ];
  const native = parseNativeDisplays(layouts.map(display => ({ id: display.id, bounds: display.physical })));
  for (const display of layouts) {
    let calls = 0;
    const physical = mapNativeDesktopRect(display.dip, rect => {
      assert.deepEqual(rect, display.dip); calls++; return display.physical;
    });
    assert.equal(matchNativeDisplay(native, physical), display.id);
    assert.equal(calls, 1);
  }
  // Multiplying the right monitor's DIP origin by its 150% scale incorrectly
  // moves x=1920 to x=2880. The OS-aware conversion must supply the origin.
  assert.throws(() => matchNativeDisplay(native, { ...layouts[2].physical, x: 2880 }), /匹配/);
});

test('display mapping fails closed on unplug, mirrored ambiguity and invalid conversion results', () => {
  const bounds = { x: -1920, y: 0, width: 1920, height: 1080 };
  assert.throws(() => matchNativeDisplay([], bounds), /匹配/);
  assert.throws(() => matchNativeDisplay([{ id: '1', bounds }, { id: '2', bounds }], bounds), /匹配/);
  assert.throws(() => mapNativeDesktopRect(bounds, () => ({ ...bounds, width: -1 })), /坐标/);
  assert.throws(() => mapNativeDesktopRect({ ...bounds, height: NaN }, () => assert.fail('must not convert invalid input')), /坐标/);
  assert.deepEqual(validateNativeRect(bounds), bounds);
  assert.equal(matchNativeDisplay([{ id: '1', bounds }], { ...bounds, width: bounds.width - 1 }), '1');
});
