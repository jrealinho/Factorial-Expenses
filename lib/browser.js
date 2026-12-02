// Starts (or reuses) a normal Microsoft Edge window with its own profile and a
// local debugging port, then attaches Playwright to it. Edge is started as a
// regular browser (not "automation controlled"), so Cloudflare treats it like
// you browsing by hand. You sign in once; the profile keeps the session.
const { chromium } = require('playwright-core');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = 9333;
const PROFILE_DIR = path.join(__dirname, '..', '.edge-profile');
const EDGE_CANDIDATES = [
  path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  path.join(process.env['ProgramFiles'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
];

async function portOpen() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    return r.ok;
  } catch {
    return false;
  }
}

async function connect() {
  if (!(await portOpen())) {
    const exe = EDGE_CANDIDATES.find((p) => fs.existsSync(p));
    if (!exe) throw new Error('Microsoft Edge not found.');
    const child = spawn(
      exe,
      [
        `--remote-debugging-port=${PORT}`,
        '--remote-debugging-address=127.0.0.1',
        `--user-data-dir=${PROFILE_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
        'https://app.factorialhr.com/my-spending/my-expenses/list/groups',
      ],
      { detached: true, stdio: 'ignore' }
    );
    child.unref();
    for (let i = 0; i < 50 && !(await portOpen()); i++) await new Promise((r) => setTimeout(r, 200));
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const context = browser.contexts()[0];
  return { browser, context };
}

async function factorialPage(context) {
  const pages = context.pages();
  return pages.find((p) => p.url().includes('app.factorialhr.com')) || pages[0] || (await context.newPage());
}

module.exports = { connect, factorialPage, PORT };
