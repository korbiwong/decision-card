# 決策卡 vault（要登入先開到，持倉喺唔同機同步）

GitHub Pages 係公開網站，冇得做 login。呢個 Worker 喺 Cloudflare 行：

- 成個 app 經佢開（內容照樣由 GitHub Pages 攞，所以 GitHub Actions 每 10 分鐘更新嘅數據一樣有）。
- 開之前要經 **Cloudflare Access** 登入（email 一次性密碼，或者 Google）。
- 「持倉」頁嘅持倉、成本、筆記、總投資會存喺 Cloudflare KV，同你嘅 email 綁定。手機同電腦登入同一個 email 就見到同一份。**唔會寫入呢個 public repo。**
- 喺 `korbiwong.github.io` 開仍然得，但嗰度唔會同步，持倉只存喺嗰部機。

## 設定（約 10 分鐘，全部喺 Cloudflare dashboard）

1. **Workers & Pages → Create → Worker**，名叫 `decision-card-vault` → Deploy → Edit code，將 `vault/worker.js` 全部貼入去 → Deploy。
2. **Storage & Databases → KV → Create**，名叫 `decision-card-vault`。返去 Worker → **Settings → Bindings → Add → KV namespace**，Variable name 打 `VAULT`，揀啱嗰個 namespace → Deploy。
3. Worker → **Access** tab → **Protect this Worker behind Access** → 揀 **All traffic** → Authentication policy 揀 email，打你自己個 email → **Apply Access**。（第一次用 Zero Trust 可能要揀一個 team 名同 Free plan。）
4. （建議）Worker → **Settings → Variables → Add**：`ALLOWED_EMAILS` = 你個 email。咁就算 Access policy 設錯，Worker 本身都只認你。
5. （選填）想用 Google 帳戶登入：Zero Trust → **Settings → Authentication → Login methods → Add new → Google**，跟指示。唔加嘅話就用 email 收 6 位數 code 登入。

開 `https://decision-card-vault.<你嘅 subdomain>.workers.dev`，登入後去「持倉」：頂部會顯示「☁️ 已同步」同你個 email。第一次會將嗰部機已有嘅持倉上傳。
