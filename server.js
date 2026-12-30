// SALAS DO JOGO: só junta as pessoas e repassa mensagens. Nada é guardado; sala vazia some.
import http from 'node:http'; import { WebSocketServer } from 'ws';
const PORTA = +process.env.PORT || 8787, PADRAO = 5, TETO = 8, MAX_SALAS = 60, LETRAS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ORIGENS = /^(https:\/\/(lego-matrix|lm-gs-7k3q9)\.vercel\.app|app:\/\/jogo|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
const salas = new Map();                                   // código -> { cod, publica, max, gente: Map(id -> ws), dono, est }
const limpa = (s, n) => String(s ?? '').replace(/[^\p{L}\p{N} _.\-]/gu, '').trim().slice(0, n);
const codigo = () => { for (let k = 0; k < 50; k++) { let c = ''; for (let i = 0; i < 4; i++) c += LETRAS[Math.random() * LETRAS.length | 0]; if (!salas.has(c)) return c; } return null; };
const manda = (w, o) => { if (w.readyState === 1) w.send(JSON.stringify(o)); };
const todos = (s, o, menos) => { const t = JSON.stringify(o); for (const w of s.gente.values()) if (w !== menos && w.readyState === 1) w.send(t); };
const resumo = s => ({ cod: s.cod, n: s.gente.size, max: s.max });
const srv = http.createServer((q, r) => { const o = q.headers.origin; const h = { 'content-type': 'application/json', 'cache-control': 'no-store', ...(o && ORIGENS.test(o) ? { 'access-control-allow-origin': o } : {}) };
  if (q.url === '/' || q.url === '/vivo') { let n = 0; for (const s of salas.values()) n += s.gente.size; r.writeHead(200, h); r.end(JSON.stringify({ ok: 1, salas: salas.size, pessoas: n })); } else { r.writeHead(404, h); r.end('{}'); } });
const wss = new WebSocketServer({ server: srv, maxPayload: 24 * 1024, perMessageDeflate: false, verifyClient: i => !i.origin || ORIGENS.test(i.origin) });
function cria(publica, max) { if (salas.size >= MAX_SALAS) return null; const cod = codigo(); if (!cod) return null; const s = { cod, publica: !!publica, max: Math.min(TETO, Math.max(2, max | 0 || PADRAO)), gente: new Map(), dono: 0, est: null, semente: Math.random() * 1e9 | 0, t0: Date.now() }; salas.set(cod, s); return s; }
function entra(w, m) {
  if (w.sala) sai(w); let s = null;
  if (m.modo === 'codigo') { s = salas.get(limpa(m.cod, 4).toUpperCase()); if (!s) return manda(w, { t: 'erro', e: 'sem-sala' }); if (s.gente.size >= s.max) return manda(w, { t: 'erro', e: 'cheia' }); }
  else if (m.modo === 'rapido') { /* a sala pública mais cheia que ainda tem vaga; lotou tudo, abre outra */ for (const q of salas.values()) if (q.publica && q.gente.size < q.max && (!s || q.gente.size > s.gente.size)) s = q; s ??= cria(true, PADRAO); }
  else s = cria(m.publica, m.max);
  if (!s) return manda(w, { t: 'erro', e: 'lotado' });
  let id = 1; while (s.gente.has(id)) id++; w.id = id; w.sala = s; w.nome = limpa(m.nome, 14) || 'Jogador ' + id; w.pele = typeof m.pele === 'object' && JSON.stringify(m.pele).length < 1500 ? m.pele : null;
  const lista = [...s.gente.values()].map(q => ({ id: q.id, nome: q.nome, pele: q.pele })); s.gente.set(id, w); if (!s.dono) s.dono = id;
  manda(w, { t: 'dentro', id, sala: s.cod, publica: s.publica, max: s.max, dono: s.dono, lista, est: s.est, semente: s.semente, idade: Date.now() - s.t0 }); todos(s, { t: 'entrou', id, nome: w.nome, pele: w.pele }, w);
}
function sai(w) { const s = w.sala; if (!s) return; w.sala = null; s.gente.delete(w.id); if (!s.gente.size) { salas.delete(s.cod); return; } todos(s, { t: 'saiu', id: w.id }); if (s.dono === w.id) { s.dono = Math.min(...s.gente.keys()); todos(s, { t: 'dono', id: s.dono }); } }
wss.on('connection', w => {
  w.vivo = true; w.fichas = 120; w.tz = Date.now(); w.on('pong', () => { w.vivo = true; }); w.on('error', () => { }); w.on('close', () => sai(w));
  w.on('message', (d, bin) => {
    const a = Date.now(); w.fichas = Math.min(160, w.fichas + (a - w.tz) * .07); w.tz = a; if (--w.fichas < 0) { if (w.fichas < -400) w.close(1008, 'muita mensagem'); return; } /* 70 por segundo, com folga */
    const s = w.sala;
    if (bin) { if (!s) return; const b = Buffer.allocUnsafe(d.length + 1); b[0] = w.id; d.copy(b, 1); for (const q of s.gente.values()) if (q !== w && q.readyState === 1 && q.bufferedAmount < 60000) q.send(b, { binary: true }); return; }
    let m; try { m = JSON.parse(d); } catch { return; } if (!m || typeof m !== 'object') return;
    if (m.t === 'entra') return entra(w, m); if (m.t === 'ping') return manda(w, { t: 'pong', a: m.a, s: a }); if (!s) return; if (m.t === 'sai') return sai(w);
    if (m.t === 'est') { if (w.id === s.dono) s.est = m.v; return; } if (m.t === 'expulsa') { if (w.id === s.dono) { const q = s.gente.get(m.id | 0); if (q && q !== w) { manda(q, { t: 'expulso' }); sai(q); } } return; }
    if (['dentro', 'entrou', 'saiu', 'dono', 'erro', 'expulso', 'pong'].includes(m.t)) return; /* só o servidor diz isso */
    m.de = w.id; if (m.para) { const q = s.gente.get(m.para | 0); if (q) manda(q, m); } else todos(s, m, w);
  });
});
setInterval(() => { for (const w of wss.clients) { if (!w.vivo) { w.terminate(); continue; } w.vivo = false; w.ping(); } }, 20000).unref();
srv.listen(PORTA, () => console.log('salas na porta', PORTA));
process.on('SIGTERM', () => { for (const w of wss.clients) w.close(1012, 'reinicio'); srv.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
