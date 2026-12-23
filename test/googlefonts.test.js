// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { FONTS, findFont, loadGoogleFont, nearestWeight } from '../web/googlefonts.js';

/** 取得まで進んだことを、通信せずに見分ける。 @param {() => Promise<unknown>} run */
async function withDeadNetwork(run) {
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  try {
    await run();
  } finally {
    globalThis.fetch = real;
  }
}

test('全書体が昇順の weights と italics を持つ', () => {
  for (const f of FONTS) {
    assert.ok(f.weights.includes(400), f.family);
    for (const list of [f.weights, f.italics]) {
      assert.deepEqual(list, [...new Set(list)].sort((a, b) => a - b), f.family);
    }
  }
  assert.deepEqual(findFont('DotGothic16')?.italics, []);
  assert.ok(findFont('Roboto')?.italics.includes(400));
});

test('無いスタイルは取得前に STYLE_UNAVAILABLE になる', () =>
  withDeadNetwork(async () => {
    for (const style of [{ weight: 500 }, { italic: true }]) {
      await assert.rejects(loadGoogleFont('DotGothic16', [65], style), { code: 'STYLE_UNAVAILABLE' });
    }
  }));

test('有るスタイル・中間のウェイト・一覧に無い書体は取得に進む', () =>
  withDeadNetwork(async () => {
    await assert.rejects(loadGoogleFont('Roboto', [65], { weight: 700, italic: true }), TypeError);
    await assert.rejects(loadGoogleFont('Roboto', [65], { weight: 450 }), TypeError);
    await assert.rejects(loadGoogleFont('Unlisted', [65], { weight: 500 }), TypeError);
  }));

test('最も近いウェイトを選び、同じ近さなら細いほうにする', () => {
  assert.equal(nearestWeight([400], 900), 400);
  assert.equal(nearestWeight([400, 700], 500), 400);
  assert.equal(nearestWeight([400, 700], 600), 700);
  assert.equal(nearestWeight([400, 600], 500), 400);
});

test('文字を 1 つも含まない書体は NOT_COVERED になる', async () => {
  const real = globalThis.fetch;
  const css = '@font-face { src: url(https://example.com/a.woff2); unicode-range: U+0-FF; }';
  globalThis.fetch = async () => new Response(css);
  try {
    await assert.rejects(loadGoogleFont('Roboto', [0x3042]), { code: 'NOT_COVERED' });
  } finally {
    globalThis.fetch = real;
  }
});

test('lgfx-font-tool/googlefonts で import できる', async () => {
  assert.equal(import.meta.resolve('lgfx-font-tool/googlefonts'), import.meta.resolve('../web/googlefonts.js'));
});

test('ダウンロードの順番や読み足しによらず、スタイルシートの順に登録する', async () => {
  const saved = { fetch: globalThis.fetch, FontFace: globalThis.FontFace, document: globalThis.document };
  // 「A」は a と c の両方に入っている。最後に登録されたものが使われる。
  const css = [
    ['a', 'U+41'],
    ['b', 'U+42'],
    ['c', 'U+41-43'],
  ]
    .map(([name, range]) => `@font-face { src: url(${name}); unicode-range: ${range}; }`)
    .join('\n');
  /** @type {Record<string, number>} 遅いものほど大きい */
  let delay = {};
  /** @type {Set<{url: string}>} */
  const fonts = new Set();
  Object.assign(globalThis, {
    fetch: async () => new Response(css),
    document: { fonts },
    FontFace: class {
      /** @param {string} _family @param {string} src */
      constructor(_family, src) {
        this.url = src.slice(4, -1);
      }
      load() {
        return new Promise((r) => setTimeout(r, delay[this.url]));
      }
    },
  });
  const order = () => [...fonts].map((f) => f.url).join('');
  try {
    for (delay of [{ a: 1, b: 10, c: 20 }, { a: 20, b: 10, c: 1 }]) {
      fonts.clear();
      await loadGoogleFont('Roboto', [0x41, 0x42]);
      assert.equal(order(), 'abc');
    }
    fonts.clear();
    const first = await loadGoogleFont('Roboto', [0x43]);
    assert.equal(order(), 'c');
    const [second] = await Promise.all([
      loadGoogleFont('Roboto', [0x41], { into: first }),
      loadGoogleFont('Roboto', [0x41, 0x42], { into: first }),
    ]);
    assert.equal(order(), 'abc', '読み足しても順番どおりで、重複しない');
    assert.equal(second.family, first.family);
    assert.deepEqual([...second.loaded].sort(), ['a', 'b', 'c']);
  } finally {
    Object.assign(globalThis, saved);
  }
});
