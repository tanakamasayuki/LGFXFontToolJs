// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBitmap, getPixel, setPixel, bitmapEquals } from '../src/model/bitmap.js';
import { subset, merge } from '../src/model/subset.js';
import { serializeFont, deserializeFont } from '../src/model/serialize.js';
import { tinyFont, bitmapFromText } from './helpers.js';
import { loadFont } from '../src/fonts/loader.js';
import { lineBoxOfModelGlyphs, toModelGlyph } from '../src/gen/generate.js';

test('Bitmap: 1bpp の get/set と MSB first', () => {
  const bmp = createBitmap(10, 2, 1);
  assert.equal(bmp.stride, 2);
  setPixel(bmp, 0, 0, 1);
  setPixel(bmp, 9, 1, 1);
  assert.equal(bmp.data[0], 0x80);
  assert.equal(bmp.data[3], 0x40);
  assert.equal(getPixel(bmp, 0, 0), 1);
  assert.equal(getPixel(bmp, 9, 1), 1);
  assert.equal(getPixel(bmp, 1, 0), 0);
  assert.equal(getPixel(bmp, -1, 0), 0);
  assert.equal(getPixel(bmp, 10, 0), 0);
});

test('生成グリフ: 8bpp の Canvas alpha を中立モデルへ保持する', () => {
  const glyph = toModelGlyph({
    code: 0x41,
    w: 3,
    h: 1,
    x: -1,
    y: 2,
    dx: 4,
    bpp: 8,
    bits: new Uint8Array([0, 96, 255]),
  });
  assert.equal(glyph.bitmap.bpp, 8);
  assert.deepEqual([...glyph.bitmap.data], [0, 96, 255]);
  assert.equal(glyph.xOffset, -1);
  assert.equal(glyph.yOffset, -3);
});

test('subset: 指定文字だけ残る（非破壊）', () => {
  const font = tinyFont();
  const sub = subset(font, 'A');
  assert.equal(sub.glyphs.size, 1);
  assert.ok(sub.glyphs.has(0x41));
  const empty = subset(font, 'B');
  assert.equal(empty.glyphs.size, 0);
  assert.equal(font.glyphs.size, 1); // 元は不変
});

test('merge: overlay 優先、メトリクス不一致は warning', () => {
  const base = tinyFont();
  const overlay = tinyFont({ ascent: 5, descent: 2, lineHeight: 8 });
  const bGlyph = {
    codepoint: 0x42,
    xOffset: 0,
    yOffset: -4,
    xAdvance: 5,
    bitmap: bitmapFromText(['###.', '#..#', '###.', '#..#']),
  };
  overlay.glyphs.set(0x42, bGlyph);
  const merged = merge(base, overlay);
  assert.equal(merged.glyphs.size, 2);
  assert.equal(merged.ascent, base.ascent); // メトリクスは base
  assert.ok(merged.meta.issues.some((i) => i.code === 'MERGE_METRICS_MISMATCH'));
});

test('生成後の行ボックス: 全グリフの上下端から再計算する', () => {
  const base = tinyFont();
  base.glyphs.set(0x42, {
    codepoint: 0x42,
    xOffset: 0,
    yOffset: -6,
    xAdvance: 4,
    bitmap: bitmapFromText(['#', '#', '#', '#', '#', '#', '#', '#']),
  });
  assert.deepEqual(lineBoxOfModelGlyphs(base.glyphs), { ascent: 6, descent: 2, height: 8 });
  assert.deepEqual(lineBoxOfModelGlyphs(new Map()), { ascent: 1, descent: 0, height: 1 });
});

test('serialize: 往復で完全一致', async () => {
  const font = await loadFont('Font2');
  const restored = deserializeFont(JSON.parse(JSON.stringify(serializeFont(font))));
  assert.equal(restored.glyphs.size, font.glyphs.size);
  assert.equal(restored.ascent, font.ascent);
  assert.equal(restored.descent, font.descent);
  assert.equal(restored.lineHeight, font.lineHeight);
  for (const [cp, g] of font.glyphs) {
    const r = restored.glyphs.get(cp);
    assert.ok(r, `U+${cp.toString(16)}`);
    assert.equal(r.xOffset, g.xOffset);
    assert.equal(r.yOffset, g.yOffset);
    assert.equal(r.xAdvance, g.xAdvance);
    assert.ok(bitmapEquals(r.bitmap, g.bitmap), `bitmap U+${cp.toString(16)}`);
  }
});

test('serialize: 版 1 の保存データを読み続けられる（仕様 §5.3）', () => {
  // 公開済みの版が書いた形。VERSION を上げても、このデータは変えずに通すこと。
  const saved = {
    format: 'lgfx-font-tool/font',
    version: 1,
    familyName: 'Saved',
    styleName: 'Regular',
    ascent: 2,
    descent: 0,
    lineHeight: 2,
    defaultCodepoint: null,
    kerning: null,
    meta: { sourceFormat: 'ttf-raster', issues: [] },
    glyphs: [
      { cp: 65, xOffset: 1, yOffset: -2, xAdvance: 4, width: 2, height: 2, bpp: 1, data: 'gEA=' },
      { cp: 66, xOffset: 0, yOffset: -1, xAdvance: 3, width: 2, height: 1, bpp: 8, data: '/4A=' },
    ],
  };
  const font = deserializeFont(saved);
  assert.equal(font.familyName, 'Saved');
  assert.equal(font.lineHeight, 2);
  const a = font.glyphs.get(65);
  assert.deepEqual([a?.xOffset, a?.yOffset, a?.xAdvance], [1, -2, 4]);
  assert.deepEqual([...(a?.bitmap.data ?? [])], [0x80, 0x40]);
  assert.deepEqual([...(font.glyphs.get(66)?.bitmap.data ?? [])], [255, 128]);
});
