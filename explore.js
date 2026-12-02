// Dev helper: runs a snippet file against the Factorial tab.
// Usage: node explore.js snippet.js   (snippet body has `page` in scope, may use await)
const fs = require('fs');
const { connect, factorialPage } = require('./lib/browser');

(async () => {
  const code = fs.readFileSync(process.argv[2], 'utf8');
  const { browser, context } = await connect();
  const page = await factorialPage(context);
  const fn = new Function('page', 'require', `return (async () => {\n${code}\n})();`);
  try {
    const out = await fn(page, require);
    if (out !== undefined) console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2));
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error('ERROR:', e.message);
  process.exit(1);
});
