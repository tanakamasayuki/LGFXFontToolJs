// @ts-check
/** 有無の判定と blank。canvas は、文字ごとに決めた濃淡を置くだけの代役を使う。 */
import test from 'node:test';
import assert from 'node:assert/strict';

/** 濃淡（横並びの画素）。書体に無い文字は代替書体のものが描かれる。 @type {Record<string, number[]>} */
const FALLBACK = { '.': [194, 236, 53], x: [200, 200], z: [90, 90], '□': [120, 120, 120] };
/** どのフォントにも無い文字の印。書体と代替で絵が違う。 */
const NOTDEF = { own: [255, 0, 255, 0, 255], generic: [255, 255] };
/** @type {Record<string, Record<string, number[]>>} */
const FACES = {
  // 「.」は 2 値化すると代替書体と同じ形、「,」はしきい値に届かない
  main: { '.': [220, 255, 115], ',': [100, 90], ' ': [] },
  second: { x: [255, 10, 255], ',': [255] },
  // 「□」の字形が、書体の .notdef と同じ
  boxy: { '□': [255, 0, 255, 0, 255], a: [255] },
  ranged: { a: [255] },
};

class FakeContext {
  constructor() {
    this.font = '';
    /** @type {number[]} */
    this.ink = [];
    this.at = [0, 0];
  }
  clearRect() {
    this.ink = [];
  }
  /** @param {string} ch */
  pixels(ch) {
    const family = /"([^"]+)"/.exec(this.font)?.[1] ?? '';
    const own = FACES[family]?.[ch];
    if (own) return own;
    if (!FALLBACK[ch]) {
      // 範囲を宣言した書体の外では、何も描かない .notdef になる環境がある
      if (family === 'ranged') return [];
      return family ? NOTDEF.own : NOTDEF.generic;
    }
    // 太字と斜体では、書体を並べたときだけ別の代替書体が選ばれるブラウザを真似る
    if (family && /^(italic|[6-9]00)/.test(this.font)) return [255, 255, 255, 255];
    return FALLBACK[ch];
  }
  /** @param {string} ch @param {number} x @param {number} y */
  fillText(ch, x, y) {
    this.ink = this.pixels(ch);
    this.at = [x, y - 1];
  }
  measureText() {
    return { width: 5 };
  }
  /** @param {number} _x @param {number} _y @param {number} w @param {number} h */
  getImageData(_x, _y, w, h) {
    const data = new Uint8ClampedArray(w * h * 4);
    this.ink.forEach((a, i) => (data[(this.at[1] * w + this.at[0] + i) * 4 + 3] = a));
    return { data };
  }
}
Object.assign(globalThis, {
  FontFace: class {},
  document: {
    fonts: Object.assign([{ family: 'ranged', unicodeRange: 'U+0-FF' }], { size: 1 }),
  },
  OffscreenCanvas: class {
    getContext() {
      return new FakeContext();
    }
  },
});
const { generateFont } = await import('../src/gen/generate.js');

test('2 値化後の形が代替書体と同じでも、濃淡が違えば有る', async () => {
  const { font, missing, blank } = await generateFont({ family: 'main', em: 16, codepoints: '. x' });
  assert.deepEqual([...font.glyphs.keys()], [0x20, 0x2e]);
  assert.deepEqual(missing, [0x78]);
  assert.deepEqual(blank, [], '空白は blank に入らない');
});

test('しきい値で消えた文字は blank に入り、補完されない', async () => {
  const r = await generateFont({
    family: 'main',
    em: 16,
    codepoints: ',x',
    fallbacks: [{ family: 'second' }],
  });
  assert.deepEqual(r.blank, [0x2c]);
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.filled, [{ index: 0, codepoints: [0x78] }]);
  assert.equal(r.font.glyphs.get(0x2c)?.bitmap.height, 0);
  assert.equal(r.font.glyphs.get(0x2c)?.xAdvance, 5);
  const low = await generateFont({ family: 'main', em: 16, codepoints: ',', threshold: 80 });
  assert.deepEqual(low.blank, []);
});

test('書体に無い文字は、代替書体の字がしきい値に届かなくても missing', async () => {
  const { missing, blank } = await generateFont({ family: 'main', em: 16, codepoints: 'z' });
  assert.deepEqual(missing, [0x7a]);
  assert.deepEqual(blank, []);
});

test('太字と斜体でも、書体に無い文字は missing', async () => {
  for (const style of [{ weight: 900 }, { italic: true }]) {
    const { font, missing } = await generateFont({ family: 'main', em: 16, codepoints: '.x', style });
    assert.deepEqual(missing, [0x78]);
    assert.deepEqual([...font.glyphs.keys()], [0x2e]);
  }
});

test('どのフォントにも無い文字は missing（.notdef を字形とみなさない）', async () => {
  for (const style of [{}, { weight: 900 }, { italic: true }]) {
    const r = await generateFont({ family: 'main', em: 16, codepoints: '. あ', style });
    assert.deepEqual(r.missing, [0x3042]);
    assert.deepEqual([...r.font.glyphs.keys()], [0x20, 0x2e]);
  }
});

test('宣言した範囲の外は、何も描かれなくても missing', async () => {
  const r = await generateFont({ family: 'ranged', em: 16, codepoints: 'aあ' });
  assert.deepEqual(r.missing, [0x3042]);
  assert.deepEqual(r.blank, []);
});

test('.notdef と同じ絵の字形は、代替書体にその文字があれば有ると分かる', async () => {
  const r = await generateFont({ family: 'boxy', em: 16, codepoints: 'a□' });
  assert.deepEqual(r.missing, []);
});
