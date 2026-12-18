// 決策卡 vault：Cloudflare Worker，要登入先用得。
// · 成個 app 經呢個 Worker 開（內容由 GitHub Pages 攞），持倉存喺 Cloudflare KV，唔會入 GitHub。
// · 登入由 Cloudflare Access 負責（Worker 嘅「Access」tab 開「Protect this Worker behind Access」→ All traffic）。
// · 冇經 Access 嘅請求一律拒絕（fail closed）。
// 要設：
//   KV binding  VAULT            一個 KV namespace
//   變數        ALLOWED_EMAILS   （選填）逗號分隔，例如 you@gmail.com；有設就只准呢啲 email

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
