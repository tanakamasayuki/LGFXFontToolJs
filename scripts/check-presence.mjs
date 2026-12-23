// @ts-check
/**
 * 文字の有無の判定を、本物の Chrome で確かめる（Linux 専用）。
 *
 *   node scripts/check-presence.mjs [chrome のパス]
 *
 * 判定は代替書体との比較なので、OS に入っているフォントで結果が変わりうる。
 * そこで、日本語フォントが見える場合と見えない場合の両方で同じ答えになるかを見る。
 * 見えない場合は、ひらがなを持つフォントを除いた fontconfig の設定で作る。
 */
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultCacheDir, resolveTypeface } from '../bin/sources.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.argv[2] ?? 'google-chrome';
/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ラテン文字だけの小さな書体。unicodeRange の付かないファイルとして読ませる。
const face = await resolveTypeface('google:Silkscreen', { cache: defaultCacheDir(), offline: false });

/** ページ側。結果は文字列の配列（空なら合格）で返す。 */
async function inPage() {
  // @ts-expect-error ページ側のパス
  const { generateFont } = await import('/src/gen/generate.js');
  const bytes = await (await fetch('/face')).arrayBuffer();
  const ascii = Array.from({ length: 95 }, (_, i) => 0x20 + i);
  const kana = Array.from({ length: 86 }, (_, i) => 0x3041 + i);
  /** @type {string[]} */
  const bad = [];
  /** @param {string} label @param {object} opts */
  const check = async (label, opts) => {
    const { font, missing } = await generateFont({ em: 16, codepoints: [...ascii, ...kana], ...opts });
    const lost = missing.filter((/** @type {number} */ c) => c < 0x3000).length;
    const absent = missing.length - lost;
    if (absent !== 86 || lost !== 0 || font.glyphs.size !== 95) {
      bad.push(`${label}: kana missing ${absent}/86, ascii missing ${lost}/0, glyphs ${font.glyphs.size}/95`);
    }
  };
  let n = 0;
  for (const unicodeRange of ['U+0-10FFFF', 'U+0-FF']) {
    const family = `Presence${++n}`;
    const loaded = new FontFace(family, bytes, { unicodeRange });
    await loaded.load();
    document.fonts.add(loaded);
    for (const style of [{}, { weight: 700 }, { weight: 900 }, { italic: true }]) {
      await check(`${unicodeRange} ${JSON.stringify(style)}`, { family, style });
    }
  }
  // document.fonts に無い、OS の書体を名前で渡す使い方
  await check('system family DejaVu Sans', { family: 'DejaVu Sans' });
  return bad;
}

const HTML = `<!doctype html><script type="module">
(${inPage})().then((bad) => { globalThis.result = { bad }; }, (e) => { globalThis.result = { error: String(e.stack) }; });
</script>`;

const TYPES = /** @type {Record<string, string>} */ ({ '.js': 'text/javascript', '.json': 'application/json' });
const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (path === '/') return res.setHeader('content-type', 'text/html').end(HTML);
  if (path === '/face') return res.end(face.bytes);
  const file = resolve(join(root, path));
  try {
    if (!file.startsWith(join(root, 'src') + sep)) throw new Error('outside src');
    const body = readFileSync(file);
    res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream').end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());

/**
 * @param {string} work Chrome のプロファイルを置く場所
 * @param {Record<string, string>} env
 * @returns {Promise<string[]>}
 */
async function run(work, env) {
  const profile = join(work, 'profile');
  const args = ['--headless', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0'];
  const child = spawn(chrome, [...args, `--user-data-dir=${profile}`, `http://127.0.0.1:${port}/`], {
    env: { ...process.env, ...env },
    stdio: 'ignore',
  });
  const exited = new Promise((r) => child.once('close', r));
  child.on('error', (e) => console.error(String(e)));
  try {
    let debug = '';
    for (let i = 0; i < 120 && !debug; i++) {
      await sleep(250);
      try {
        debug = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
      } catch {
        // まだ起動していない
      }
    }
    if (!debug) throw new Error(`${chrome} did not start`);
    let page;
    for (let i = 0; i < 40 && !page; i++) {
      const tabs = await (await fetch(`http://127.0.0.1:${debug}/json/list`)).json();
      page = tabs.find((/** @type {any} */ t) => t.type === 'page' && t.url.includes(`:${port}/`));
      if (!page) await sleep(250);
    }
    if (!page) throw new Error('the test page did not open');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, e) => {
      ws.onopen = r;
      ws.onerror = e;
    });
    /** @returns {Promise<{bad?: string[], error?: string} | undefined>} */
    const poll = () =>
      new Promise((r, e) => {
        ws.onmessage = (m) => r(JSON.parse(m.data).result?.result?.value);
        ws.onclose = () => e(new Error('Chrome closed the connection'));
        const params = { expression: 'globalThis.result', returnByValue: true };
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params }));
      });
    for (let i = 0; i < 240; i++) {
      const result = await poll();
      if (result?.error) throw new Error(result.error);
      if (result?.bad) return result.bad;
      await sleep(250);
    }
    throw new Error('no answer within 60 s');
  } finally {
    child.kill();
    await exited;
  }
}

/** ひらがなを持つフォントのファイル。 @param {Record<string, string>} [env] */
const kanaFonts = (env = {}) =>
  execFileSync('fc-list', [':charset=3042', 'file'], { encoding: 'utf8', env: { ...process.env, ...env } })
    .split('\n')
    .map((line) => line.replace(/:\s*$/, '').trim())
    .filter(Boolean);

let failed = false;
const work = mkdtempSync(join(tmpdir(), 'lgfx-presence-'));
try {
  const files = kanaFonts();
  if (files.length === 0) throw new Error('install a Japanese font first (fonts-ipafont-gothic)');
  const conf = join(work, 'fonts.conf');
  const globs = files.map((f) => `<glob>${f.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</glob>`);
  writeFileSync(
    conf,
    `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n` +
      `<include>/etc/fonts/fonts.conf</include>\n` +
      `<selectfont><rejectfont>${globs.join('\n')}</rejectfont></selectfont>\n</fontconfig>\n`,
  );
  const hidden = { FONTCONFIG_FILE: conf };
  if (kanaFonts(hidden).length > 0) throw new Error('could not hide the Japanese fonts');

  for (const [label, env] of /** @type {[string, Record<string, string>][]} */ ([
    ['with a Japanese system font', {}],
    ['without one', hidden],
  ])) {
    const bad = await run(mkdtempSync(join(work, 'run-')), env);
    console.log(`${bad.length ? 'NG' : 'ok'}  ${label}`);
    for (const line of bad) console.log(`    ${line}`);
    if (bad.length) failed = true;
  }
} finally {
  server.close();
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // 終了しかけの Chrome がまだ書いていることがある。検査の合否とは関係ない。
  }
}
process.exitCode = failed ? 1 : 0;
