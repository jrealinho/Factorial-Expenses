// Page helpers for Factorial's expense screens. Selectors are based on the
// Portuguese UI (labels like "Data da viagem", "Guardar como rascunho").
// Nothing here ever clicks a button that sends a group or expense for approval.
const BASE = 'https://app.factorialhr.com';
const GROUPS_URL = `${BASE}/my-spending/my-expenses/list/groups`;

const MONTHS_PT = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- Be gentle with Factorial --------------------------------------------------
// Every page load and every address lookup goes through pace(): at least
// PACE_MS between them, so the program behaves like a (fast) person, never a burst.
// Slow responses are waited for (long timeouts) instead of retried.
const PACE_MS = 2500;
const SLOW_TIMEOUT = 60000;
let lastHit = 0;
async function pace() {
  const wait = lastHit + PACE_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastHit = Date.now();
}
async function nav(page, url) {
  await pace();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: SLOW_TIMEOUT });
}

const parseNum = (s) => (s ? Number(String(s).replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')) : NaN);

async function ensureSignedIn(page, ask) {
  await nav(page, GROUPS_URL);
  for (;;) {
    try {
      await page.getByRole('button', { name: 'Adicionar grupo' }).waitFor({ timeout: SLOW_TIMEOUT });
      return;
    } catch {
      await ask('Factorial is not signed in (or Cloudflare is checking). Sign in in the Edge window, open the "Grupos" page, then press Enter here.');
      if (!page.url().includes('/my-spending/my-expenses/list/groups')) await nav(page, GROUPS_URL);
    }
  }
}

// Returns [{ name, status, href, count }] from the groups table.
async function listGroups(page) {
  await nav(page, GROUPS_URL);
  await page.getByRole('button', { name: 'Adicionar grupo' }).waitFor();
  await page.locator('main table tbody tr').first().waitFor({ timeout: SLOW_TIMEOUT }).catch(() => {});
  return page.$$eval('main table tbody tr', (rows) =>
    rows.map((r) => {
      const cells = [...r.querySelectorAll('td')].map((c) => c.innerText.replace(/\s*Ver\s*$/, '').trim());
      const a = r.querySelector('a[href*="/my-expenses/groups/"]');
      return { name: cells[0], status: cells[1], count: Number(cells[2]) || 0, href: a ? a.getAttribute('href') : null };
    })
  );
}

async function createGroup(page, name) {
  await nav(page, GROUPS_URL);
  await page.getByRole('button', { name: 'Adicionar grupo' }).click();
  const input = page.getByRole('textbox', { name: 'Nome do grupo' });
  await input.waitFor();
  await input.fill(name);
  await page.getByRole('button', { name: 'Criar', exact: true }).click();
  // Factorial normally opens the new group; fall back to finding it in the list.
  await page.waitForURL(/\/my-expenses\/groups\/\d+/, { timeout: SLOW_TIMEOUT }).catch(() => {});
  if (/\/my-expenses\/groups\/\d+/.test(page.url())) return page.url().replace(BASE, '').split('?')[0];
  const g = (await listGroups(page)).find((x) => x.name === name);
  if (!g) throw new Error(`Group ${name} was not created.`);
  return g.href;
}

async function openMileageForm(page, groupHref) {
  await nav(page, BASE + groupHref + '/new-mileage');
  await page.getByRole('textbox', { name: 'Data da viagem' }).waitFor({ timeout: SLOW_TIMEOUT });
  await sleep(500);
}

async function pickOption(page, input, query, choose) {
  await input.click();
  await input.press('Control+A');
  await input.press('Backspace');
  // One address lookup per field: paste all but the last letter, then type the last
  // one, so the autocomplete fires once instead of once per keystroke.
  await pace();
  await input.fill(query.slice(0, -1));
  await input.pressSequentially(query.slice(-1));
  const opts = page.getByRole('option');
  await opts.first().waitFor({ timeout: SLOW_TIMEOUT });
  await sleep(700); // let the suggestion list settle
  const texts = await opts.allInnerTexts();
  const idx = choose(texts.map((t) => t.trim()));
  if (idx < 0) throw new Error(`No suitable suggestion for "${query}". Got: ${texts.join(' / ')}`);
  const label = texts[idx].trim();
  await opts.nth(idx).click();
  return label;
}

async function setOrigin(page, originQuery, originLabel) {
  const main = page.locator('main');
  return pickOption(page, main.getByRole('textbox', { name: 'Origem' }), originQuery, (t) => t.findIndex((x) => x === originLabel));
}

async function setRoundTrip(page) {
  const sw = page.locator('main').getByRole('switch', { name: 'Ida e volta' });
  if ((await sw.getAttribute('aria-checked')) !== 'true') await sw.click();
  await sleep(300);
  if ((await sw.getAttribute('aria-checked')) !== 'true') throw new Error('Could not tick "Ida e volta".');
}

async function readTrip(page) {
  const main = page.locator('main');
  return {
    km: parseNum(await main.getByRole('textbox', { name: 'Distância total' }).inputValue()),
    amount: parseNum(await main.getByRole('textbox', { name: 'Quantia' }).inputValue()),
  };
}

// Picks a destination and waits until Factorial recalculates distance and amount.
// With preferLabel, the suggestion with exactly that text is chosen when present.
async function setDestination(page, town, preferLabel) {
  const main = page.locator('main');
  const before = await readTrip(page);
  const label = await pickOption(page, main.getByRole('textbox', { name: 'Destino' }), town, (t) => {
    const exact = preferLabel ? t.indexOf(preferLabel) : -1;
    return exact >= 0 ? exact : t.findIndex((x) => /,\s*Portugal$/.test(x));
  });
  for (let i = 0; i < SLOW_TIMEOUT / 250; i++) {
    await sleep(250);
    const now = await readTrip(page);
    if (now.amount > 0 && (now.amount !== before.amount || now.km !== before.km)) {
      await sleep(400);
      return { label, ...(await readTrip(page)) };
    }
  }
  const now = await readTrip(page);
  if (now.amount > 0) return { label, ...now }; // same value as before (e.g. same town)
  throw new Error(`Factorial did not calculate a distance for ${label}.`);
}

async function setDate(page, isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  await page.getByRole('textbox', { name: 'Data da viagem' }).click();
  const grid = page.getByRole('grid').first();
  await grid.waitFor();
  const target = y * 12 + (m - 1);
  for (let i = 0; i < 24; i++) {
    // Month is a button with value="0..11"; year is a text input.
    const gm = Number(await page.getByRole('combobox', { name: 'Selecionar mês' }).first().getAttribute('value'));
    const gy = Number(await page.getByRole('combobox', { name: 'Selecionar ano' }).first().inputValue());
    if (!Number.isInteger(gm) || !(gy > 2000)) throw new Error(`Could not read the calendar's month/year (${gm}/${gy}).`);
    const cur = gy * 12 + gm;
    if (cur === target) break;
    await page.getByRole('button', { name: cur > target ? 'Anterior' : 'Próxima' }).first().click();
    await sleep(250);
  }
  await grid.locator('button[name="day"]:not(.day-outside)', { hasText: new RegExp(`^${d}$`) }).first().click();
  await sleep(300);
  const shown = await page.getByRole('textbox', { name: 'Data da viagem' }).inputValue();
  // Field shows e.g. "01 dez 2026".
  const expected = `${String(d).padStart(2, '0')} ${MONTHS_PT[m - 1].slice(0, 3)} ${y}`;
  const ok = new RegExp(`^${String(d).padStart(2, '0')}\\s+${MONTHS_PT[m - 1].slice(0, 3)}\\.?\\s+${y}$`).test(shown.trim().toLowerCase());
  if (!ok) throw new Error(`Date not set correctly (field shows "${shown}", expected "${expected}").`);
}

async function expandSection(page, heading) {
  const btn = page.locator(`xpath=//h2[normalize-space()="${heading}"]/following::button[1]`);
  if ((await btn.innerText()).includes('Mostrar')) await btn.click();
  await sleep(400);
}

async function setCostCentre(page, centre) {
  await expandSection(page, 'Centros de custos');
  const main = page.locator('main');
  await main.getByRole('combobox', { name: 'Centro de custos' }).first().click();
  await page.getByRole('option', { name: centre, exact: true }).click();
  await sleep(400);
  const ded = main.getByRole('textbox', { name: 'Dedicação (%)' }).first();
  if ((await ded.inputValue()) !== '100') await ded.fill('100');
}

async function setExtraInfo(page, description, reference) {
  await expandSection(page, 'Informação adicional');
  const main = page.locator('main');
  await main.getByRole('textbox', { name: 'Descrição' }).fill(description);
  await main.getByRole('textbox', { name: 'Referência interna' }).fill(reference);
}

// The ONLY save action used anywhere: keeps the expense as a draft.
async function saveAsDraft(page) {
  const formUrl = page.url();
  await page.getByRole('button', { name: 'Guardar como rascunho' }).first().click();
  await page.waitForURL((u) => u.toString() !== formUrl, { timeout: SLOW_TIMEOUT });
  await sleep(1500);
}

// Reads the group page: status, total and each expense's Alertas / date / amount.
// Alerts are computed by Factorial after saving, so wait until every row has one.
async function readGroup(page, groupHref) {
  let rows = [];
  // At most 4 page loads, with growing pauses (10s, 20s, 30s) between them.
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await sleep(10000 * attempt);
    await nav(page, BASE + groupHref);
    await page.getByRole('button', { name: 'Nova despesa' }).waitFor({ timeout: SLOW_TIMEOUT });
    await page.locator('main table tbody tr').first().waitFor({ timeout: SLOW_TIMEOUT }).catch(() => {});
    await sleep(2000);
    rows = await page.$$eval('main table', (tables) => {
      const t = tables[0];
      if (!t) return [];
      const heads = [...t.querySelectorAll('thead th')].map((h) => h.innerText.trim());
      const col = (name) => heads.findIndex((h) => h.startsWith(name));
      const ci = { alert: col('Alertas'), amount: col('Total do documento'), date: col('Data do documento'), status: col('Estado') };
      return [...t.querySelectorAll('tbody tr')]
        .map((r) => {
          const cells = [...r.querySelectorAll('td')].map((c) => c.innerText.replace(/\bVer\b/g, '').replace(/\s+/g, ' ').trim());
          const a = r.querySelector('a[href*="/my-expenses/expenses/"]');
          return { href: a && a.getAttribute('href'), alert: cells[ci.alert], amount: cells[ci.amount], date: cells[ci.date], status: cells[ci.status] };
        })
        .filter((r) => r.href);
    });
    if (rows.length && rows.every((r) => r.alert)) break;
  }
  const main = await page.locator('main').innerText();
  const status = (main.match(/\n(Rascunho|Pendente|Aprovado|Pago|Rejeitado)\n/) || [])[1];
  return { status, rows: rows.map((r) => ({ ...r, amount: parseNum(r.amount) })) };
}

// Reads an expense's detail page: destination label and amount.
async function readExpense(page, expenseHref) {
  await nav(page, BASE + expenseHref);
  await page.getByText('Destino', { exact: true }).first().waitFor({ timeout: SLOW_TIMEOUT });
  await sleep(800);
  const t = (await page.locator('main').innerText()).replace(/\nEditar/g, '');
  const pick = (k) => (t.split('\n' + k + '\n')[1] || '').split('\n').find((x) => x.trim()) || '';
  return { origin: pick('Origem').trim(), destination: pick('Destino').trim(), date: pick('Data').trim(), amount: parseNum(pick('Quantia')) };
}

// Deletes ONE draft expense from the group page (row "Actions" → "Eliminar" → confirm).
async function deleteExpense(page, groupHref, expenseHref) {
  await nav(page, BASE + groupHref);
  await page.getByRole('button', { name: 'Nova despesa' }).waitFor({ timeout: SLOW_TIMEOUT });
  const row = page.locator('main table tbody tr', { has: page.locator(`a[href$="${expenseHref}"]`) });
  await row.first().waitFor({ timeout: SLOW_TIMEOUT });
  if ((await row.count()) !== 1) throw new Error(`Expected one row for ${expenseHref}, found ${await row.count()}.`);
  if (!(await row.innerText()).includes('Rascunho')) throw new Error(`${expenseHref} is not a draft; not deleting it.`);
  await row.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: 'Eliminar', exact: true }).click();
  // Confirmation popup: the only button named exactly "Eliminar" on the page.
  const confirm = page.getByRole('button', { name: 'Eliminar', exact: true }).last();
  await confirm.waitFor({ timeout: SLOW_TIMEOUT });
  await confirm.click();
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    if ((await page.locator(`main a[href$="${expenseHref}"]`).count()) === 0) return;
  }
  throw new Error(`Expense ${expenseHref} still shows after deleting.`);
}

module.exports = {
  SLOW_TIMEOUT,
  readGroup,
  readExpense,
  deleteExpense,
  BASE, GROUPS_URL, sleep, ensureSignedIn, listGroups, createGroup, openMileageForm, setOrigin,
  setRoundTrip, setDestination, readTrip, setDate, setCostCentre, setExtraInfo, saveAsDraft,
};
