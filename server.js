// SALAS DO JOGO: só junta as pessoas e repassa mensagens. Nada é guardado; sala vazia some.
// Binário que começa com 0xFE: o segundo byte diz para quem vai (bit 0 = pessoa 1 ... bit 7 = pessoa 8). Sem isso, vai para todos.
// Silêncio de 5 s: {t:'ausente',id} para a sala e o papel de dono passa adiante; voltou a falar: {t:'presente',id}; 15 s: sai da sala como quem caiu. Só mensagem do jogo conta como sinal de vida: o ping do WebSocket é respondido pelo intermediário da hospedagem mesmo depois que a pessoa caiu. Com 1,5 s de silêncio o servidor manda {t:'oi'} e o jogo responde {t:'oi'} na mesma hora, sem depender de relógio (aba escondida atrasa os relógios).
// Quem cai (sem mandar 'sai') tem a vaga guardada por 45 s: volta com {modo:'volta', cod, chave} e recebe o mesmo número. Sala sem ninguém espera o mesmo tempo.
import http from 'node:http'; import { randomBytes } from 'node:crypto'; import { WebSocketServer } from 'ws';
const PORTA = +process.env.PORT || 8787, PADRAO = 5, TETO = 8, MAX_SALAS = 60, ESPERA = +process.env.ESPERA || 45000, /* silêncio até ser dado como ausente e até sair da sala */ AUSENTE = +process.env.AUSENTE || 5000, SOME = +process.env.SOME || 15000, LETRAS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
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
const ocupa = s => { const a = Date.now(); let n = s.gente.size; for (const [id, v] of s.vagas) if (v.ate < a) s.vagas.delete(id); else n++; return n; }; /* gente dentro + vagas guardadas de quem caiu */
const EHCOD = new RegExp('^[' + LETRAS + ']{4}$');
function cria(publica, max, pede) { if (salas.size >= MAX_SALAS) faxina(); if (salas.size >= MAX_SALAS) return null; const cod = pede || codigo(); if (!cod) return null; const s = { cod, publica: !!publica, max: Math.min(TETO, Math.max(2, max | 0 || PADRAO)), gente: new Map(), vagas: new Map(), vazia: 0, dono: 0, est: null, semente: Math.random() * 1e9 | 0, t0: Date.now() }; salas.set(cod, s); return s; }
const busca = c => { const s = salas.get(c); if (s && !s.gente.size && Date.now() > s.vazia) { salas.delete(c); return null; } return s || null; };
const faxina = () => { const a = Date.now(); for (const [c, s] of salas) if (!s.gente.size && a > s.vazia) salas.delete(c); };
function entra(w, m) {
  if (w.sala) sai(w); let s = null, id = 0;
  if (m.modo === 'volta') { const c = limpa(m.cod, 4).toUpperCase(); s = busca(c); if (s) { for (const [i, v] of s.vagas) if (v.chave === m.chave) { id = i; s.vagas.delete(i); } /* trocou de rede e a ligação velha ainda parece viva: a nova toma o lugar dela */ if (!id) for (const [i, q] of s.gente) if (q.chave === m.chave) { id = i; q.sala = null; s.gente.delete(i); todos(s, { t: 'saiu', id: i, caiu: 1 }); q.terminate(); break; } if (!id && ocupa(s) >= s.max) return manda(w, { t: 'erro', e: 'cheia' }); } else if (EHCOD.test(c)) s = cria(m.publica, m.max, c); /* o servidor reiniciou: a sala renasce com o mesmo código */ else return manda(w, { t: 'erro', e: 'sem-sala' }); }
  else if (m.modo === 'codigo') { s = busca(limpa(m.cod, 4).toUpperCase()); if (!s) return manda(w, { t: 'erro', e: 'sem-sala' }); if (ocupa(s) >= s.max) return manda(w, { t: 'erro', e: 'cheia' }); }
  else if (m.modo === 'rapido') { /* a sala pública mais cheia que ainda tem vaga; lotou tudo, abre outra */ for (const q of salas.values()) if (q.publica && q.gente.size && ocupa(q) < q.max && (!s || q.gente.size > s.gente.size)) s = q; s ??= cria(true, PADRAO); }
  else s = cria(m.publica, m.max);
  if (!s) return manda(w, { t: 'erro', e: 'lotado' });
  if (!id) { id = 1; while (s.gente.has(id) || s.vagas.has(id)) id++; } w.chave = randomBytes(9).toString('base64url'); w.id = id; w.sala = s; w.nome = limpa(m.nome, 14) || 'Jogador ' + id; w.pele = typeof m.pele === 'object' && JSON.stringify(m.pele).length < 1500 ? m.pele : null;
  const lista = [...s.gente.values()].map(q => ({ id: q.id, nome: q.nome, pele: q.pele, ...(q.fora ? { fora: 1 } : {}) })); s.gente.set(id, w); if (!s.gente.has(s.dono)) s.dono = id;
  manda(w, { t: 'dentro', id, chave: w.chave, sala: s.cod, publica: s.publica, max: s.max, dono: s.dono, lista, est: s.est, semente: s.semente, idade: Date.now() - s.t0 }); todos(s, { t: 'entrou', id, nome: w.nome, pele: w.pele }, w);
}
function sai(w, caiu) { const s = w.sala; if (!s) return; w.sala = null; s.gente.delete(w.id); if (caiu) s.vagas.set(w.id, { chave: w.chave, ate: Date.now() + ESPERA }); if (!s.gente.size) { if (caiu) s.vazia = Date.now() + ESPERA; else if (!ocupa(s)) salas.delete(s.cod); else s.vazia = Math.max(...[...s.vagas.values()].map(v => v.ate)); return; } todos(s, { t: 'saiu', id: w.id, ...(caiu ? { caiu: 1 } : {}) }); if (s.dono === w.id) passa(s); }
/* o dono passa para quem está presente, de menor número */
function passa(s) { const p = [...s.gente.values()].filter(q => !q.fora).map(q => q.id), id = Math.min(...(p.length ? p : s.gente.keys())); if (id === s.dono) return; s.dono = id; todos(s, { t: 'dono', id }); }
function ouvi(w) { w.ult = Date.now(); if (!w.fora) return; w.fora = false; const s = w.sala; if (!s) return; todos(s, { t: 'presente', id: w.id }, w); if (s.gente.get(s.dono)?.fora !== false && s.dono !== w.id) passa(s); }
wss.on('connection', w => {
  w.fora = false; w.ult = Date.now(); w.fichas = 120; w.tz = Date.now(); w.on('error', () => { }); w.on('close', () => sai(w, true));
  w.on('message', (d, bin) => { try { recebe(w, d, bin); } catch (e) { console.error('mensagem', e.message); } }); /* nada que uma pessoa mande derruba a sala das outras */
});
function recebe(w, d, bin) {
    ouvi(w); const a = Date.now(); w.fichas = Math.min(160, w.fichas + (a - w.tz) * .07); w.tz = a; if (--w.fichas < 0) { if (w.fichas < -400) w.close(1008, 'muita mensagem'); return; } /* 70 por segundo, com folga */
    const s = w.sala;
    if (bin) { const k = d[0] === 0xFE ? 2 : 0; if (!s || d.length <= k) return; const so = k ? d[1] : 255; const b = Buffer.allocUnsafe(d.length - k + 1); b[0] = w.id; d.copy(b, 1, k); for (const q of s.gente.values()) if (q !== w && so >> q.id - 1 & 1 && q.readyState === 1 && q.bufferedAmount < 60000) q.send(b, { binary: true }); return; }
    let m; try { m = JSON.parse(d); } catch { return; } if (!m || typeof m !== 'object') return;
    if (m.t === 'entra') return entra(w, m); if (m.t === 'ping') return manda(w, { t: 'pong', a: m.a, s: a }); if (!s || m.t === 'oi') return; if (m.t === 'sai') return sai(w);
    if (m.t === 'est') { if (w.id === s.dono && JSON.stringify(m.v ?? null).length < 2000) s.est = m.v; return; } if (m.t === 'expulsa') { if (w.id === s.dono) { const q = s.gente.get(m.id | 0); if (q && q !== w) { manda(q, { t: 'expulso' }); sai(q); } } return; }
    if (['dentro', 'entrou', 'saiu', 'dono', 'erro', 'expulso', 'pong', 'ausente', 'presente', 'oi'].includes(m.t)) return; /* só o servidor diz isso */
    m.de = w.id; if (m.para) { const q = s.gente.get(m.para | 0); if (q) manda(q, m); } else todos(s, m, w);
}
setInterval(() => { const a = Date.now(); for (const w of wss.clients) { const q = a - w.ult; if (q > SOME) { sai(w, true); w.terminate(); continue; } if (q > AUSENTE && !w.fora) { w.fora = true; const s = w.sala; if (s) { todos(s, { t: 'ausente', id: w.id }, w); if (s.dono === w.id) passa(s); } } if (q > AUSENTE * .3) manda(w, { t: 'oi' }); } }, Math.min(1000, AUSENTE / 5)).unref(); setInterval(faxina, 20000).unref();
srv.listen(PORTA, () => console.log('salas na porta', PORTA));
process.on('SIGTERM', () => { for (const w of wss.clients) w.close(1012, 'reinicio'); srv.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
