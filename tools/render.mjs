/**
 * Deterministic renderer.
 *   node tools/render.mjs <effect> still --shot hero --t 0,2.5,5 [--quality high] [--w 960 --h 540] [--set key=val] [--sheet] [--out file.png]
 *   node tools/render.mjs <effect> sheet --shot hero [--n 12]          evenly spaced contact sheet of a shot
 *   node tools/render.mjs <effect> strip --shot hero --t 3 [--n 6]     consecutive frames, for checking motion
 *   node tools/render.mjs <effect> video [--shot film|name] [--quality cinematic] [--crf 15] [--clean] [--from sec --duration sec] [--out file.mp4]
 * <effect> is a folder name in effects/ (or its number), or any path to a folder with index.html.
 */
import fs from 'fs'; import path from 'path'; import { ROOT, serve, body, launch, gpuSlot, ff, BT709, args } from './lib.mjs';
const a = args(process.argv.slice(2)), [who, mode = 'sheet'] = a._; if (!who) { console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]); process.exit(1); }
let dir = who.includes('/') ? who : 'effects/' + (/^\d+$/.test(who) ? fs.readdirSync(path.join(ROOT, 'effects')).find((d) => d.startsWith(who.padStart(2, '0') + '-')) : who); dir = dir.replace(/^\.\//, '').replace(/\/+$/, ''); const id = dir.startsWith('effects/') ? path.basename(dir) : dir.replace(/^lib\//, '').replace(/[\\/:]+/g, '-'); // unique per folder
const num = (x) => (x == null || x === true ? undefined : +x), fps = num(a.fps) || 30, params = {}; for (const s of [].concat(a.set || [])) { const [k, v] = s.split('='); params[k] = v === 'true' ? true : v === 'false' ? false : isNaN(v) ? v : +v; }
const q = {}; for (const s of [].concat(a.q || [])) { const [k, v] = s.split('='); q[k] = isNaN(v) ? v : +v; } if (a.sub) q.subframes = +a.sub;
const free = await gpuSlot(); let enc = null, raws = [], failed = false; const errs = [];
const srv = await serve(0, { '/__frame': async (rq, rs) => { const b = await body(rq); if (enc) { await new Promise((ok) => enc.stdin.write(b, ok)); } else raws.push(b); rs.end('ok'); } });
const browser = await launch(); const t0 = Date.now();
try {
  const page = await (await browser.newContext()).newPage(); page.setDefaultTimeout(0);
  page.on('console', (m) => { const t = m.text(); if (m.type() === 'error' || t.startsWith('[gpu]')) { if (errs.length < 12) errs.push(t); } else if (t.startsWith('[phx]') || a.verbose) console.log(t); }); page.on('pageerror', (e) => errs.push('PAGE: ' + (e.stack || e.message)));
  await page.goto(`http://127.0.0.1:${srv.port}/${dir}/index.html?capture=1`); await page.waitForFunction('window.phx?.ready', null, { timeout: 20000 }).catch(() => { throw new Error('effect module failed to load\n' + errs.join('\n')); });
  const fx = await page.evaluate(() => ({ film: phx.effect.film || Object.keys(phx.effect.shots), shots: Object.fromEntries(Object.entries(phx.effect.shots).map(([k, s]) => [k, s.duration || 8])) }));
  const run = (o) => page.evaluate((o) => phx.capture(o), { quality: a.quality || (mode === 'video' ? 'cinematic' : 'high'), width: num(a.w), height: num(a.h), params, fps, q, post: a.clean ? { grain: 0 } : undefined, ...o });
  const show = (r) => { console.log(`${r.frames} frame(s), ${r.msPerFrame.toFixed(0)} ms/frame at ${r.width}x${r.height}, wall ${(r.wall / 1000).toFixed(1)} s`); if (r.errors.length) failed = true; };
  if (mode === 'video') {
    const list = !a.shot || a.shot === 'film' ? fx.film : [a.shot], w = num(a.w) || 1920, h = num(a.h) || 1080, out = path.resolve(ROOT, a.out || `media/effects/${id}.mp4`); fs.mkdirSync(path.dirname(out), { recursive: true });
    enc = ff(['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-r', String(fps), '-i', '-', '-c:v', 'libx264', '-preset', a.preset || 'slow', '-crf', String(a.crf || 15), ...BT709, out], { stdin: true });
    for (const s of list) { console.log(`shot ${s} (${fx.shots[s]} s)`); show(await run({ shot: s, width: w, height: h, duration: num(a.duration), from: num(a.from) })); } enc.stdin.end(); await enc.done; console.log('wrote ' + path.relative(ROOT, out));
  } else {
    const shot = a.shot || fx.film[0], dur = fx.shots[shot]; if (!dur) throw new Error(`no shot "${shot}" (have ${Object.keys(fx.shots)})`); let times, w = num(a.w), h = num(a.h);
    if (mode === 'sheet') { const n = num(a.n) || 12; times = Array.from({ length: n }, (_, i) => (i + 0.5) / n * dur); w ||= 640; h ||= 360; } else if (mode === 'strip') { const n = num(a.n) || 6; times = Array.from({ length: n }, (_, i) => (num(a.t) || 0) + i * (num(a.step) || 1) / fps); w ||= 640; h ||= 360; } else { times = String(a.t ?? dur / 2).split(',').map(Number); w ||= 1920; h ||= 1080; }
    const r = await run({ shot, times, width: w, height: h }); show(r);
    raws.forEach((b, i) => { let s = 0, hi = 0, lo = 0, n = 0; for (let k = 0; k < b.length; k += 404) { const y = 0.2126 * b[k] + 0.7152 * b[k + 1] + 0.0722 * b[k + 2]; s += y; n++; if (y > 250) hi++; if (y < 4) lo++; } console.log(`  t=${times[i]?.toFixed(2)}  mean ${(s / n / 2.55).toFixed(1)}%  clipped ${(hi / n * 100).toFixed(1)}%  black ${(lo / n * 100).toFixed(1)}%`); });
    const tile = (mode !== 'still' || a.sheet) && raws.length > 1, base = path.resolve(ROOT, a.out || `.work/${id}/${mode}-${shot}.png`); fs.mkdirSync(path.dirname(base), { recursive: true });
    const save = async (bufs, out, vf) => { const e = ff(['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-i', '-', ...(vf ? ['-vf', vf] : []), '-frames:v', '1', '-pix_fmt', 'rgb24', '-update', '1', out], { stdin: true }); for (const b of bufs) e.stdin.write(b); e.stdin.end(); await e.done; console.log('wrote ' + out); };
    if (tile) { const cols = raws.length <= 4 ? 2 : 3, rows = Math.ceil(raws.length / cols), tw = num(a.tw) || 640; await save(raws, base, `scale=${tw}:-2:flags=area,tile=${cols}x${rows}:padding=4`); } else for (let i = 0; i < raws.length; i++) await save([raws[i]], raws.length > 1 ? base.replace(/\.png$/, `-${times[i]}.png`) : base);
  }
} catch (e) { failed = true; console.log('FAILED: ' + e.message.slice(0, 3000)); } finally { await browser.close().catch(() => {}); srv.close(); free(); }
if (errs.length) { failed = true; console.log('ERRORS:\n' + errs.join('\n').slice(0, 6000)); } console.log(`total ${((Date.now() - t0) / 1000).toFixed(1)} s`); process.exit(failed ? 1 : 0);
