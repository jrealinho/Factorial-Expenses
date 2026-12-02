// Dev helper: dumps the current Factorial tab (HTML + accessibility snapshot)
// into ./snapshots so the page structure can be studied. Read-only.
// Usage: node inspect.js [label]
const fs = require('fs');
const path = require('path');
const { connect, factorialPage } = require('./lib/browser');

(async () => {
  const label = (process.argv[2] || 'page').replace(/[^\w-]/g, '_');
  const { browser, context } = await connect();
  const page = await factorialPage(context);
  const dir = path.join(__dirname, 'snapshots');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.join(dir, `${stamp}_${label}`);
  fs.writeFileSync(`${base}.html`, await page.content());
  fs.writeFileSync(`${base}.aria.yml`, await page.locator('body').ariaSnapshot());
  console.log('URL:', page.url());
  console.log('Saved', `${base}.html`, 'and .aria.yml');
  await browser.close(); // only detaches; Edge stays open
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
