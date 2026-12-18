// 決策卡 vault：Cloudflare Worker，要登入先用得。
// · 成個 app 經呢個 Worker 開（內容由 GitHub Pages 攞），持倉存喺 Cloudflare KV，唔會入 GitHub。
// · 登入由 Cloudflare Access 負責（Worker 嘅「Access」tab 開「Protect this Worker behind Access」→ All traffic）。
// · 冇經 Access 嘅請求一律拒絕（fail closed）。
// 要設：
//   KV binding  VAULT            一個 KV namespace
//   變數        ALLOWED_EMAILS   （選填）逗號分隔，例如 you@gmail.com；有設就只准呢啲 email
//   Secret      ANTHROPIC_API_KEY（選填）有就 app 嘅 Claude 功能唔使喺瀏覽器貼 key

const ORIGIN = 'https://korbiwong.github.io/decision-card';
const MAX_BYTES = 200_000;

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

async function who(ctx, env) {
  if (!ctx || !ctx.access || typeof ctx.access.getIdentity !== 'function') return { err: 'Access 未開：去 Worker 嘅 Access tab 開「Protect this Worker behind Access」（All traffic）。' };
  let id = null;
  try { id = await ctx.access.getIdentity(); } catch (e) { /* 下面處理 */ }
  const email = id && String(id.email || '').toLowerCase();
  if (!email) return { err: '未登入' };
  const allow = String(env.ALLOWED_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  if (allow.length && !allow.includes(email)) return { err: '呢個 email 冇權限：' + email, status: 403 };
  return { email };
}

export default {
  async fetch(request, env, ctx) {
    const me = await who(ctx, env);
    if (me.err) return new Response(me.err, { status: me.status || 401, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    const url = new URL(request.url);

    if (url.pathname === '/api/holdings') {
      if (!env.VAULT) return json({ error: 'KV 未綁定：Worker Settings → Bindings 加 KV namespace，名叫 VAULT。' }, 500);
      const key = 'holdings:' + me.email;
      if (request.method === 'GET') {
        const v = await env.VAULT.get(key, 'json');
        return json({ email: me.email, data: v || null });
      }
      if (request.method === 'PUT') {
        if (request.headers.get('x-vault') !== '1') return json({ error: 'bad request' }, 400);   // 擋 cross-site form post
        const body = await request.text();
        if (body.length > MAX_BYTES) return json({ error: 'too large' }, 413);
        let data; try { data = JSON.parse(body); } catch (e) { return json({ error: 'bad json' }, 400); }
        if (!data || !Array.isArray(data.holdings)) return json({ error: 'bad shape' }, 400);
        data.at = new Date().toISOString();
        await env.VAULT.put(key, JSON.stringify(data));
        return json({ ok: true, at: data.at, email: me.email });
      }
      return json({ error: 'method' }, 405);
    }

    // Claude：用 Worker secret ANTHROPIC_API_KEY 代 app 叫 Anthropic（key 唔會落到瀏覽器）。只有登入咗嘅你用得。
    if (url.pathname === '/api/claude') {
      if (request.method !== 'POST' || request.headers.get('x-vault') !== '1') return json({ error: { type: 'bad_request', message: 'bad request' } }, 400);
      if (!env.ANTHROPIC_API_KEY) return json({ error: { type: 'vault_config_error', message: 'ANTHROPIC_API_KEY secret 未設' } }, 500);
      const body = await request.text();
      if (body.length > 400_000) return json({ error: { type: 'bad_request', message: 'too large' } }, 413);
      const h = { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': request.headers.get('anthropic-version') || '2023-06-01' };
      const beta = request.headers.get('anthropic-beta'); if (beta) h['anthropic-beta'] = beta;
      const up = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: h, body });
      return new Response(up.body, { status: up.status, headers: { 'content-type': up.headers.get('content-type') || 'application/json', 'cache-control': 'no-store' } });
    }

    // 持倉報價：app 傳持倉代號嚟（唔喺 GitHub 報價名單嗰啲，例如新上市），Worker 去 Yahoo 攞最近收市／延遲價。
    if (url.pathname === '/api/quote') {
      const m = url.searchParams.get('m') === 'HK' ? 'HK' : 'US', hist = url.searchParams.get('hist') === '1';
      const codes = [...new Set(String(url.searchParams.get('codes') || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean))].slice(0, hist ? 5 : 40);
      const ok = c => /^\^[A-Z]{2,7}$/.test(c) || (m === 'HK' ? /^\d{1,5}$/ : /^[A-Z.\-]{1,6}$/).test(c);   // ^ 開頭 = 指數（^HSI、^GSPC）
      const q = {}, bars = {};
      await Promise.all(codes.filter(ok).map(async c => {
        const sym = c.startsWith('^') ? c : m === 'HK' ? String(parseInt(c, 10)).padStart(4, '0') + '.HK' : c;
        try {
          const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + (hist ? '?range=1y&interval=1d' : '?range=5d&interval=1d'), { headers: { 'user-agent': 'Mozilla/5.0' }, cf: { cacheTtl: hist ? 600 : 60 } });
          if (!r.ok) return;
          const j = await r.json(), res = j && j.chart && j.chart.result && j.chart.result[0];
          if (!res) return;
          const meta = res.meta || {}, ts = res.timestamp || [], qt = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
          const closes = (qt.close || []).map((v, i) => [v, i]).filter(([v]) => Number.isFinite(v));
          const p = Number.isFinite(meta.regularMarketPrice) ? meta.regularMarketPrice : (closes.length ? closes[closes.length - 1][0] : NaN);
          if (!Number.isFinite(p)) return;
          const prev = closes.length > 1 ? closes[closes.length - 2][0] : meta.chartPreviousClose;
          const li = closes.length ? closes[closes.length - 1][1] : ts.length - 1;
          const r3 = v => Math.round(v * 1000) / 1000;
          q[c] = { p: r3(p), prev: Number.isFinite(prev) ? r3(prev) : null, chg: Number.isFinite(prev) && prev ? Math.round((p - prev) / prev * 10000) / 100 : null,
            h: Number.isFinite((qt.high || [])[li]) ? r3(qt.high[li]) : null, l: Number.isFinite((qt.low || [])[li]) ? r3(qt.low[li]) : null,
            d: ts[li] ? new Date(ts[li] * 1000).toISOString().slice(0, 10) : null };
          if (hist) bars[c] = ts.map((t, i) => ({ d: new Date(t * 1000).toISOString().slice(0, 10), h: Number.isFinite((qt.high || [])[i]) ? r3(qt.high[i]) : null, l: Number.isFinite((qt.low || [])[i]) ? r3(qt.low[i]) : null, c: Number.isFinite((qt.close || [])[i]) ? r3(qt.close[i]) : null, v: Number.isFinite((qt.volume || [])[i]) ? qt.volume[i] : 0 })).filter(b => b.c != null);
        } catch (e) { /* 攞唔到就略過 */ }
      }));
      return json(hist ? { m, q, bars, at: new Date().toISOString() } : { m, q, at: new Date().toISOString() });
    }

    // 其他：由 GitHub Pages 攞 app 同數據（只准 GET／HEAD）
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    const up = await fetch(ORIGIN + path + url.search, { cf: { cacheTtl: path.endsWith('.json') ? 0 : 60 } });
    const h = new Headers(up.headers);
    h.set('cache-control', path.endsWith('.json') || path.endsWith('.html') ? 'no-store' : 'public, max-age=300');
    h.set('x-frame-options', 'DENY');
    h.set('referrer-policy', 'no-referrer');
    return new Response(up.body, { status: up.status, headers: h });
  },
};
