// Vercel üçün server: api.php ilə eyni əməliyyatlar. Lövhələr Postgres-də (Neon), şəkillər Vercel Blob-da.
import { neon } from '@neondatabase/serverless';
import { put, head } from '@vercel/blob';
import sharp from 'sharp';
import { createHash, randomBytes } from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';

const DB_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
const sql = DB_URL ? neon(DB_URL) : null;
const SERPER_KEY = process.env.SERPER_KEY || '';

class Fail extends Error { constructor(m, code = 400) { super(m); this.code = code; } }
const fail = (m, code) => { throw new Fail(m, code); };
const json = (d, code = 200, h = {}) => new Response(JSON.stringify(d), { status: code, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...h } });
const sha = s => createHash('sha256').update(s).digest('hex');

let ready;
const init = () => sql ? ready ??= (async () => {
  await sql`CREATE TABLE IF NOT EXISTS boards(id TEXT PRIMARY KEY,name TEXT,open INT,owner TEXT,at BIGINT)`;
  await sql`CREATE TABLE IF NOT EXISTS items(id TEXT,b TEXT,owner TEXT,data TEXT,PRIMARY KEY(b,id))`;
  await sql`CREATE TABLE IF NOT EXISTS hits(who TEXT,kind TEXT,at BIGINT)`;
  await sql`CREATE TABLE IF NOT EXISTS recent(who TEXT,q TEXT,at BIGINT,PRIMARY KEY(who,q))`;
})().catch(e => { ready = null; throw e; }) : fail('Baza qoşulmayıb: Vercel-də Neon (Postgres) bazasını bu layihəyə qoş', 503);

const ident = s => typeof s === 'string' && /^\w{1,60}$/.test(s) ? s : fail('Yanlış id');
const name = s => { s = (typeof s === 'string' ? s : '').trim(); return s === '' ? 'Yeni lövhə' : [...s].slice(0, 40).join(''); };
const numeric = v => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v));
async function board(id) { const [b] = await sql`SELECT * FROM boards WHERE id=${ident(id)}`; return b || fail('Lövhə tapılmadı', 404); }
async function limit(req, kind, max) {
  if (!sql) return;
  await init();
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || req.headers.get('x-real-ip') || '';
  const who = sha(ip), now = Math.floor(Date.now() / 1000);
  await sql`DELETE FROM hits WHERE at<${now - 3600}`;
  const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM hits WHERE who=${who} AND kind=${kind}`;
  if (n >= max) fail('Çox sorğu göndərdin, bir az sonra yenidən yoxla', 429);
  await sql`INSERT INTO hits VALUES(${who},${kind},${now})`;
}

/** Şəkli yoxlayır, kiçildir, JPG kimi yenidən kodlaşdırıb Blob-a yazır. */
async function store(buf) {
  let meta;
  try { meta = await sharp(buf, { limitInputPixels: 24_000_000 }).metadata(); } catch { fail('Bu fayl şəkil deyil'); }
  if (!['jpeg', 'png', 'gif', 'webp'].includes(meta.format)) fail('Bu fayl şəkil deyil');
  let out;
  try {
    out = await sharp(buf, { limitInputPixels: 24_000_000 }).rotate()
      .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 86 }).toBuffer();
  } catch { fail('Şəkil oxunmadı'); }
  const id = randomBytes(12).toString('hex') + '.jpg';
  await put('u/' + id, out, { access: 'public', contentType: 'image/jpeg', addRandomSuffix: false });
  return id;
}

// Blob ünvanı: açardan mağazanın adı çıxır; alınmasa head() ilə soruşulur.
function blobBase() {
  const m = /^vercel_blob_rw_([a-z\d]+)_/i.exec(process.env.BLOB_READ_WRITE_TOKEN || '');
  return m ? `https://${m[1].toLowerCase()}.public.blob.vercel-storage.com/` : '';
}
async function image(id) {
  if (!/^[a-f\d]{24}\.jpg$/.test(id || '')) return new Response('Not found', { status: 404 });
  let r = blobBase() ? await fetch(blobBase() + 'u/' + id) : null;
  if (!r?.ok) { try { r = await fetch((await head('u/' + id)).url); } catch { r = null; } }
  if (!r?.ok) return new Response('Not found', { status: 404 });
  return new Response(r.body, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable' } });
}

/** Yalnız ictimai IPv4 ünvanlardan yükləyir: daxili şəbəkəyə sorğu bağlıdır. */
const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(a, p, 'ipv4');
const safeLookup = (host, opts, cb) => dns.lookup(host, { family: 4 }, (err, addr) => {
  if (err) return cb(err);
  if (!net.isIPv4(addr) || blocked.check(addr, 'ipv4')) return cb(new Error('blocked'));
  opts?.all ? cb(null, [{ address: addr, family: 4 }]) : cb(null, addr, 4);
});
function get(url) {
  return new Promise(resolve => {
    let u; try { u = new URL(url); } catch { return resolve(null); }
    if (!['http:', 'https:'].includes(u.protocol) || !u.hostname || u.username || u.password) return resolve(null);
    if (u.port && !['80', '443'].includes(u.port)) return resolve(null);
    if (net.isIP(u.hostname.replace(/^\[|\]$/g, '')) && (!net.isIPv4(u.hostname) || blocked.check(u.hostname, 'ipv4'))) return resolve(null);
    const req = (u.protocol === 'https:' ? https : http).get(u, { lookup: safeLookup, timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0 (VisionBoard)', Accept: 'image/jpeg,image/png,image/webp,image/gif' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return resolve({ to: new URL(res.headers.location, u).href }); }
      if (res.statusCode !== 200) { res.resume(); return resolve(null); }
      const parts = []; let size = 0;
      res.on('data', c => { size += c.length; if (size > 12_000_000) { req.destroy(); resolve(null); } else parts.push(c); });
      res.on('end', () => resolve({ buf: Buffer.concat(parts) }));
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}
async function download(url) {
  for (let n = 0; n < 4; n++) { const r = await get(url); if (!r) return null; if (r.buf) return r.buf; url = r.to; }
  return null;
}
async function api(url, init) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(9000) }).catch(() => null);
  if (r && (r.status === 401 || r.status === 403)) fail('Axtarış açarı qəbul olunmadı: Vercel-də SERPER_KEY dəyərini yoxla', 502);
  if (!r || r.status !== 200) fail('Axtarış xidməti cavab vermədi', 502);
  return r.json().catch(() => ({}));
}

const writes = ['board', 'rename', 'delboard', 'item', 'delitem', 'upload', 'import', 'addrecent', 'delrecent'];
async function handle(req) {
  const q = new URL(req.url).searchParams, a = q.get('a') || '';
  if (a === 'img') return image(q.get('id'));
  if (a === 'ping') return json({ ok: true });
  const key = req.headers.get('x-key') || '', me = key.length >= 16 ? sha(key) : '';
  // Bütün lövhələr hamı üçün açıqdır: hər kəs əlavə edir, dəyişir və silir.
  if (writes.includes(a) && req.method !== 'POST') fail('POST lazımdır', 405);
  if (!['search', 'upload', 'import'].includes(a)) await init();
  const body = req.method === 'POST' && a !== 'upload' ? await req.json().catch(() => ({})) : {};
  const inp = body && typeof body === 'object' ? body : {};

  switch (a) {
    case 'boards':
      return json((await sql`SELECT * FROM boards ORDER BY at`).map(b => ({ id: b.id, name: b.name, open: true, at: Number(b.at), mine: true })));
    case 'items': {
      const b = await board(q.get('b'));
      return json((await sql`SELECT * FROM items WHERE b=${b.id}`).map(r => ({ ...JSON.parse(r.data), id: r.id, mine: true })));
    }
    case 'board':
      await limit(req, 'board', 100);
      await sql`INSERT INTO boards VALUES(${ident(inp.id)},${name(inp.name)},${inp.open ? 1 : 0},${me},${Date.now()})`;
      return json({ ok: true });
    case 'rename': case 'delboard': {
      const b = await board(inp.id);
      if (a === 'rename') await sql`UPDATE boards SET name=${name(inp.name)} WHERE id=${b.id}`;
      else { await sql`DELETE FROM items WHERE b=${b.id}`; await sql`DELETE FROM boards WHERE id=${b.id}`; }
      return json({ ok: true });
    }
    case 'item': {
      const b = await board(inp.b), it = inp.item && typeof inp.item === 'object' ? inp.item : {}, id = ident(it.id);
      const [old] = await sql`SELECT owner FROM items WHERE b=${b.id} AND id=${id}`;
      if (!old) { const [{ n }] = await sql`SELECT COUNT(*)::int AS n FROM items WHERE b=${b.id}`; if (n >= 200) fail('Lövhədə yer qalmayıb (200 kart)'); }
      const d = { type: it.type === 'note' ? 'note' : 'photo', text: [...String(it.text ?? '')].slice(0, 400).join('') };
      for (const k of ['x', 'y', 'w', 'ih', 'rot', 'pin', 'paper', 'fs', 'z']) d[k] = numeric(it[k]) ? +it[k] : 0;
      for (const k of ['img', 'art']) d[k] = typeof it[k] === 'string' && /^[\w.-]{1,80}$/.test(it[k]) ? it[k] : '';
      await sql`INSERT INTO items VALUES(${id},${b.id},${me},${JSON.stringify(d)}) ON CONFLICT(b,id) DO UPDATE SET data=excluded.data`;
      return json({ ok: true });
    }
    case 'delitem': {
      const b = await board(inp.b), id = ident(inp.id);
      await sql`DELETE FROM items WHERE b=${b.id} AND id=${id}`;
      return json({ ok: true });
    }
    case 'upload': {
      await limit(req, 'upload', 600);
      const buf = Buffer.from(await req.arrayBuffer());
      if (!buf.length || buf.length > 12_000_000) fail('Şəkil yüklənmədi (ən çoxu 12 MB)');
      return json({ id: await store(buf) });
    }
    case 'import': {
      await limit(req, 'upload', 600);
      for (const u of [inp.url, inp.alt]) {
        if (typeof u !== 'string' || !u) continue;
        const buf = await download(u);
        if (buf) { try { return json({ id: await store(buf) }); } catch (e) { if (!(e instanceof Fail)) throw e; } }
      }
      fail('Sayt bu şəkli verməyə icazə vermir, başqasını seç', 422);
    }
    // son axtarılanlar: hər brauzerin öz açarı ilə bazada saxlanır
    case 'recent':
      if (!me) return json([]);
      return json((await sql`SELECT q FROM recent WHERE who=${me} ORDER BY at DESC LIMIT 8`).map(r => r.q));
    case 'addrecent': {
      const t = [...String(inp.q ?? '').trim()].slice(0, 60).join('');
      if (!me || [...t].length < 2) return json({ ok: true });
      await sql`DELETE FROM recent WHERE who=${me} AND lower(q)=lower(${t})`;
      await sql`INSERT INTO recent VALUES(${me},${t},${Date.now()})`;
      await sql`DELETE FROM recent WHERE who=${me} AND q NOT IN (SELECT q FROM recent WHERE who=${me} ORDER BY at DESC LIMIT 8)`;
      return json({ ok: true });
    }
    case 'delrecent':
      if (me) { if (inp.all) await sql`DELETE FROM recent WHERE who=${me}`; else await sql`DELETE FROM recent WHERE who=${me} AND lower(q)=lower(${String(inp.q ?? '')})`; }
      return json({ ok: true });
    case 'search': {
      const s = [...String(q.get('q') || '').trim()].slice(0, 120).join(''), p = Math.max(1, Math.min(10, parseInt(q.get('p')) || 1));
      if (!s) fail('Söz yaz'); await limit(req, 'search', 300);
      if (SERPER_KEY) {
        const r = await api('https://google.serper.dev/images', { method: 'POST', headers: { 'X-API-KEY': SERPER_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ q: s, page: p, num: 30, safe: 'active' }) });
        return json({ source: 'google', items: (r.images || []).map(x => ({ url: x.imageUrl || '', thumb: x.thumbnailUrl || x.imageUrl || '', title: x.title || '', w: x.imageWidth || 0, h: x.imageHeight || 0 })) });
      }
      const r = await api(`https://api.openverse.org/v1/images/?page_size=20&page=${p}&q=${encodeURIComponent(s)}`, { headers: { 'User-Agent': 'VisionBoard/1.0' } });
      return json({ source: 'openverse', items: (r.results || []).map(x => ({ url: x.url || '', thumb: x.thumbnail || '', title: x.title || '', w: x.width || 0, h: x.height || 0 })) });
    }
    default: fail('Belə əməliyyat yoxdur', 404);
  }
}

async function run(req) {
  try { return await handle(req); }
  catch (e) { if (e instanceof Fail) return json({ error: e.message }, e.code); console.error(e); return json({ error: 'Server xətası' }, 500); }
}
export const GET = run, POST = run;
