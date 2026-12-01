// Renders the social share card (1200x630) to src/web/public/og.png using the installed Chrome. Run: npm run og
import { chromium } from '@playwright/test';

const html = `<!doctype html><meta charset="utf-8"><style>
  body{margin:0;width:1200px;height:630px;background:#0f172a;color:#f8fafc;font-family:Inter,system-ui,sans-serif;display:flex;flex-direction:column;justify-content:center;padding:0 90px;box-sizing:border-box}
  .brand{font-size:34px;font-weight:700;color:#7fb6f5;margin-bottom:28px;letter-spacing:.5px}
  h1{font-size:74px;line-height:1.08;margin:0 0 30px;font-weight:800;max-width:980px}
  p{font-size:32px;color:#cbd5e1;margin:0;max-width:960px;line-height:1.35}
  .chips{margin-top:44px;display:flex;gap:14px}
  .chip{font-size:24px;padding:10px 20px;border-radius:999px;background:#1e293b;color:#e2e8f0;border:1px solid #334155}
</style>
<div class="brand">PR Risk Gate</div>
<h1>Know where to look first in any pull request</h1>
<p>Paste a public GitHub PR or repo. Get a deterministic, explainable risk report. No AI judging your PR.</p>
<div class="chips"><span class="chip">Invented dependencies</span><span class="chip">Leaked secrets</span><span class="chip">Weakened tests</span></div>`;

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.screenshot({ path: 'src/web/public/og.png' });
await browser.close();
console.log('wrote src/web/public/og.png');
