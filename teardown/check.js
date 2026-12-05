// Public website check (phone view): does the homepage make it easy to contact the business right now?
// Usage: node teardown/check.js teardown/sites.txt > teardown/result.json
const fs = require('fs');
const { chromium, devices } = require('playwright');
(async () => {
  const urls = fs.readFileSync(process.argv[2], 'utf8').split('\n').map(s => s.trim()).filter(Boolean);
  const browser = await chromium.launch();
  const out = [];
  for (const url of urls) {
    const ctx = await browser.newContext({ ...devices['Pixel 7'] });
    const page = await ctx.newPage();
    const r = { url };
    try {
      const t0 = Date.now();
      const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      r.status = resp && resp.status(); r.domMs = Date.now() - t0;
      await page.waitForLoadState('load', { timeout: 30000 }).catch(() => {});
      r.loadMs = Date.now() - t0;
      await page.waitForTimeout(4000);
      r.finalUrl = page.url();
      Object.assign(r, await page.evaluate(() => {
        const a = [...document.querySelectorAll('a[href]')].map(x => x.getAttribute('href') || '');
        const html = document.documentElement.outerHTML.toLowerCase();
        const vis = el => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
        const wa = [...document.querySelectorAll('a[href*="wa.me"],a[href*="whatsapp"],[class*="whatsapp" i],[id*="whatsapp" i]')];
        const tel = [...document.querySelectorAll('a[href^="tel:"]')];
        return {
          whatsapp: wa.length > 0, whatsappVisible: wa.some(vis),
          tel: tel.length > 0, telVisible: tel.some(vis),
          form: document.querySelectorAll('form').length > 0 || document.querySelectorAll('input[type=tel]').length > 0,
          chatWidget: /tawk|intercom|freshchat|zoho.*salesiq|crisp|livechat|haptik|yellow\.ai|gallabox|interakt|wati/.test(html),
          title: document.title.slice(0, 80),
        };
      }));
    } catch (e) { r.error = e.message.split('\n')[0].slice(0, 160); }
    out.push(r); console.error(JSON.stringify(r));
    await ctx.close();
  }
  await browser.close();
  console.log(JSON.stringify({ checked: new Date().toISOString(), device: 'Pixel 7', results: out }, null, 1));
})();
