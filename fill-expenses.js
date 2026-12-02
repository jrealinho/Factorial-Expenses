// Creates this month's mileage expenses in Factorial as DRAFTS.
// It never sends a group or an expense for approval: you review and send them yourself.
//
//   node fill-expenses.js                 current month (group yyyy/mm)
//   node fill-expenses.js --month 2026/11 a specific month
//   node fill-expenses.js --dry-run       plan + show trips, save nothing
//   node fill-expenses.js --trips 3       force 2 or 3 trips
//   node fill-expenses.js --check         only check the month's group and fix date problems
const fs = require('fs');
const path = require('path');
const readline = require('readline/promises');
const { connect, factorialPage } = require('./lib/browser');
const F = require('./lib/factorial');
const P = require('./lib/planner');

const CONFIG = {
  originQuery: 'layer8',
  originLabel: 'LAYER8, Lisboa, Portugal',
  costCentre: '401 - Shared Resources',
  description: 'Reunião com cliente',
  reference: '17-59-UF',
};

const DATA = path.join(__dirname, 'data');
const readJson = (f, d) => (fs.existsSync(path.join(DATA, f)) ? JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')) : d);
const writeJson = (f, v) => fs.writeFileSync(path.join(DATA, f), JSON.stringify(v, null, 2) + '\n');

function parseArgs(argv) {
  const a = { dryRun: false, yes: false, check: false, month: null, trips: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') a.dryRun = true;
    else if (argv[i] === '--check') a.check = true;
    else if (argv[i] === '--yes') a.yes = true; // accepted for old habits; there is no confirmation any more
    else if (argv[i] === '--month') a.month = argv[++i];
    else if (argv[i] === '--trips') a.trips = Number(argv[++i]);
    else throw new Error(`Unknown option ${argv[i]}`);
  }
  if (a.trips && ![2, 3].includes(a.trips)) throw new Error('--trips must be 2 or 3');
  return a;
}

const eur = (n) => `${n.toFixed(2).replace('.', ',')} €`;

// Factorial alerts that are about the date (fixable by moving the trip to another day).
const DATE_ALERT = /fim de semana|feriado|data do documento|posterior/i;

// Check of what Factorial actually has.
// Returns { problems: [text], rows, dateFixes: [row] } — dateFixes are expenses whose only issues are the date.
async function verifyGroup(page, groupHref, ym, expectedCount, quiet = false) {
  console.log('\nChecking the group in Factorial...');
  const g = await F.readGroup(page, groupHref);
  const problems = [];
  const dateFixes = [];
  if (g.status !== 'Rascunho') problems.push(`Group status is "${g.status}", expected "Rascunho".`);
  if (expectedCount != null && g.rows.length !== expectedCount) problems.push(`Group has ${g.rows.length} expenses, expected ${expectedCount}.`);
  if (![2, 3].includes(g.rows.length)) problems.push(`Group has ${g.rows.length} trips; it should have 2 or 3.`);
  for (const r of g.rows) {
    const [d, m, y] = (r.date || '').split('/').map(Number);
    r.day = d;
    const dateIssues = [];
    const otherIssues = [];
    if (r.alert !== 'Em política') (DATE_ALERT.test(r.alert || '') ? dateIssues : otherIssues).push(`alert: ${r.alert || '(none)'}`);
    if (y !== ym.year || m !== ym.month) dateIssues.push('date outside the month');
    else if (!P.isWorkingDay(y, m, d)) dateIssues.push('weekend or holiday');
    if (r.status !== 'Rascunho') otherIssues.push(`status ${r.status}`);
    const maxAmt = P.RULES.tripMax[g.rows.length];
    if (maxAmt && (r.amount < P.RULES.tripMin || r.amount > maxAmt)) otherIssues.push(`amount outside ${P.RULES.tripMin}–${maxAmt} €`);
    const issues = [...dateIssues, ...otherIssues];
    console.log(`  ${r.date}  ${eur(r.amount).padStart(9)}  ${issues.length ? 'PROBLEM: ' + issues.join('; ') : 'OK (Em política)'}`);
    if (issues.length) problems.push(`${r.date} ${eur(r.amount)} → ${issues.join('; ')}  ${F.BASE}${r.href}`);
    if (dateIssues.length && !otherIssues.length) dateFixes.push(r);
  }
  const total = g.rows.reduce((s, r) => s + r.amount, 0);
  console.log(`  Total: ${eur(total)}`);
  if (total < P.RULES.totalMin || total > P.RULES.totalMax) problems.push(`Total ${eur(total)} is outside ${P.RULES.totalMin}–${P.RULES.totalMax} €.`);
  if (!quiet) {
    if (problems.length) {
      console.log('\n!! Problems found:');
      for (const p of problems) console.log('   - ' + p);
    } else console.log('  Everything looks fine.');
  }
  return { problems, rows: g.rows, dateFixes };
}

// Fills one mileage expense and saves it as a draft. Returns what Factorial calculated.
async function saveTrip(page, groupHref, trip, preferLabel) {
  await F.openMileageForm(page, groupHref);
  await F.setDate(page, trip.date);
  await F.setOrigin(page, CONFIG.originQuery, CONFIG.originLabel);
  await F.setRoundTrip(page);
  const r = await F.setDestination(page, trip.destination, preferLabel);
  if (preferLabel && r.label !== preferLabel) throw new Error(`Factorial suggested "${r.label}" instead of "${preferLabel}". Stopped before saving.`);
  // Distances come from a cache; if Factorial's route changed slightly, keep going: the final check verifies the total.
  if (trip.amount != null && Math.abs(r.amount - trip.amount) > 0.01) console.log(`   note: ${r.label} is now ${eur(r.amount)} (was ${eur(trip.amount)})`);
  await F.setRoundTrip(page);
  await F.setCostCentre(page, CONFIG.costCentre);
  await F.setExtraInfo(page, CONFIG.description, CONFIG.reference);
  await F.saveAsDraft(page);
  return r;
}

// Re-creates every date-problem expense on a valid working day, then deletes the bad one.
// Same destination and amount; only the date changes. Repeats the check until clean (max 3 rounds).
async function fixAndVerify(page, groupHref, ym, expectedCount, history) {
  for (let round = 1; ; round++) {
    const v = await verifyGroup(page, groupHref, ym, expectedCount, true);
    if (!v.dateFixes.length || round > 3) {
      if (v.problems.length) {
        console.log('\n!! Problems that still need your attention:');
        for (const p of v.problems) console.log('   - ' + p);
      } else console.log('  Everything looks fine.');
      return v.problems;
    }
    console.log(`\nFixing ${v.dateFixes.length} expense(s) with a date problem (round ${round})...`);
    const okDays = v.rows.filter((r) => !v.dateFixes.includes(r)).map((r) => r.day);
    const badDays = v.dateFixes.map((r) => r.day);
    for (const bad of v.dateFixes) {
      const exp = await F.readExpense(page, bad.href);
      if (exp.origin !== CONFIG.originLabel) throw new Error(`${bad.href} has origin "${exp.origin}", not ${CONFIG.originLabel}. Not touching it.`);
      // Prefer a valid day nobody uses yet; otherwise share a day with another trip.
      const free = P.candidateDays(ym, new Date(), [...badDays, ...okDays]);
      const any = P.candidateDays(ym, new Date(), badDays);
      const pool = free.length ? free : any;
      if (!pool.length) throw new Error(`No valid working day left in ${P.groupName(ym)} to move ${exp.destination} to.`);
      const day = pool[P.randInt(0, pool.length - 1)];
      const newDate = `${ym.year}-${P.pad(ym.month)}-${P.pad(day)}`;
      const h = history.find((x) => x.label === exp.destination && x.month === P.groupName(ym));
      const query = h ? h.destination : exp.destination.replace(/,\s*Portugal$/, '');
      console.log(`  ${exp.destination}: ${bad.date} → ${newDate}`);
      await saveTrip(page, groupHref, { date: newDate, destination: query, amount: exp.amount }, exp.destination);
      await F.deleteExpense(page, groupHref, bad.href);
      okDays.push(day);
      if (h) h.date = newDate;
      else history.push({ month: P.groupName(ym), date: newDate, destination: query, label: exp.destination, amount: exp.amount });
      writeJson('history.json', history);
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => rl.question(q + ' ');

  const towns = readJson('destinations.json', { towns: [] }).towns;
  const history = readJson('history.json', []);
  const measured = readJson('measured.json', {});
  const ym = P.resolveMonth(args.month);
  const gName = P.groupName(ym);

  console.log(`\nFactorial mileage expenses for ${gName}${args.dryRun ? '  (DRY RUN: nothing will be saved)' : ''}`);
  if (!args.check) P.pickDates(ym, 2); // fails early if there are no working days to use yet
  const { browser, context } = await connect();
  const page = await factorialPage(context);
  page.setDefaultTimeout(F.SLOW_TIMEOUT); // wait for a slow Factorial instead of retrying
  await page.bringToFront();

  try {
    await F.ensureSignedIn(page, ask);

    // --- Group checks -------------------------------------------------------
    const groups = await F.listGroups(page);
    let group = groups.find((g) => g.name === gName);
    if (args.check) {
      if (!group) throw new Error(`No group ${gName} found.`);
      let { problems, dateFixes } = await verifyGroup(page, group.href, ym, null);
      if (dateFixes.length) problems = await fixAndVerify(page, group.href, ym, null, history);
      await page.goto(F.BASE + group.href);
      if (problems.length) process.exitCode = 1;
      return;
    }
    if (group && group.status !== 'Rascunho') throw new Error(`Group ${gName} exists and is "${group.status}", not a draft. Leaving it alone.`);
    if (group && group.count > 0) throw new Error(`Group ${gName} already has ${group.count} expense(s). Delete them (or the group) first if you want to regenerate.`);
    const probeGroup = group || groups.find((g) => g.status === 'Rascunho');
    if (!probeGroup) {
      if (args.dryRun) throw new Error(`Dry run needs a draft group to open the form in. Create ${gName} first or run without --dry-run.`);
    }

    // --- Plan: try destinations in a form (not saved) to read real amounts ----
    // Only towns on the list are used, new or repeated (old trips to places no longer listed are not repeated).
    const townKm = Object.fromEntries(towns.map((t) => [t.name, t.km]));
    // "New" = never visited. Once fewer than 10 never-visited towns are left, "new" means
    // not visited in the last 12 months instead, so the program never runs dry.
    const everUsed = new Set(history.map((h) => h.destination));
    const neverUsed = towns.filter((t) => !everUsed.has(t.name));
    const cutoff = P.groupName({ year: ym.month === 12 ? ym.year : ym.year - 1, month: (ym.month % 12) + 1 });
    const usedBefore = neverUsed.length >= 10 ? everUsed : new Set(history.filter((h) => h.month >= cutoff).map((h) => h.destination));
    if (usedBefore !== everUsed) console.log(`(Only ${neverUsed.length} never-visited towns left; "new" now means not visited since ${cutoff}. Consider adding towns to data/destinations.json.)`);
    // Scale the rough catalogue distances by how real Factorial distances compared so far.
    const ratios = Object.keys(measured).filter((t) => townKm[t]).map((t) => measured[t].km / (2 * townKm[t])).sort((a, b) => a - b);
    const calib = ratios.length ? ratios[Math.floor(ratios.length / 2)] : 1;
    const est = (t) => (measured[t] ? measured[t].amount : townKm[t] * 2 * calib * P.RULES.eurPerKm);

    let formReady = false;
    let planGroupHref = probeGroup ? probeGroup.href : null;
    if (!planGroupHref) {
      planGroupHref = await F.createGroup(page, gName); // real run: create the (empty, draft) group now
      group = { name: gName, href: planGroupHref, status: 'Rascunho', count: 0 };
      console.log(`Created draft group ${gName}.`);
    }
    // Address lookups cost Factorial a request each: reuse known distances, and cap new lookups.
    const MAX_LOOKUPS = 20;
    let lookups = 0;
    async function probe(town) {
      if (measured[town]) {
        const c = measured[town];
        process.stdout.write(`   known ${town.padEnd(26)} ${eur(c.amount).padStart(9)}  (${c.km} km)\n`);
        return { ...c };
      }
      if (++lookups > MAX_LOOKUPS) throw new Error(`Stopped after ${MAX_LOOKUPS} address lookups to avoid loading Factorial. Run it again later; the distances found so far are saved.`);
      if (!formReady) {
        await F.openMileageForm(page, planGroupHref);
        await F.setOrigin(page, CONFIG.originQuery, CONFIG.originLabel);
        await F.setRoundTrip(page);
        formReady = true;
      }
      const r = await F.setDestination(page, town);
      measured[town] = { label: r.label, km: r.km, amount: r.amount };
      writeJson('measured.json', measured);
      process.stdout.write(`   tried ${town.padEnd(26)} ${eur(r.amount).padStart(9)}  (${r.km} km)\n`);
      return r;
    }

    let plan = null;
    for (let attempt = 1; attempt <= 4 && !plan; attempt++) {
      const shape = P.tripShape(args.trips);
      console.log(`\nPlanning ${shape.n} trips (attempt ${attempt})...`);
      const trips = [];
      let sum = 0;
      let failed = false;
      for (let i = 0; i < shape.n && !failed; i++) {
        const taken = new Set(trips.map((t) => t.destination));
        const allowed = Object.keys(townKm).filter((t) => !taken.has(t) && (!shape.mustBeNew[i] || !usedBefore.has(t)));
        const repeats = allowed.filter((t) => usedBefore.has(t));
        const target = P.targetFor(i, shape.n, sum);
        const left = shape.n - i - 1;
        let chosen = null;

        if (target !== null) {
          // Prefer a previous destination for trips that don't have to be new (half the time).
          const preferRepeat = !shape.mustBeNew[i] && Math.random() < 0.5;
          const near = (list) => list.filter((t) => Math.abs(est(t) - target) <= Math.max(10, target * 0.18)).sort((a, b) => Math.abs(est(a) - target) - Math.abs(est(b) - target));
          const order = [...(preferRepeat ? P.shuffle(near(repeats)) : []), ...P.shuffle(near(allowed).slice(0, 5)), ...near(allowed).slice(5, 12)];
          for (const t of [...new Set(order)].slice(0, 8)) {
            const r = await probe(t);
            const rem = (P.RULES.totalMin + P.RULES.totalMax) / 2 - sum - r.amount;
            if (Math.abs(r.amount - target) <= Math.max(12, target * 0.25) && r.amount >= P.RULES.tripMin && r.amount <= P.RULES.tripMax[shape.n] && P.feasible(rem, left, shape.n)) {
              chosen = { destination: t, ...r };
              break;
            }
          }
        } else {
          const lo = Math.max(P.RULES.totalMin - sum, P.RULES.tripMin);
          const hi = Math.min(P.RULES.totalMax - sum, P.RULES.tripMax[shape.n]);
          const mid = (lo + hi) / 2;
          if (lo > hi) failed = true;
          const byDist = (list) => list.filter((t) => Math.abs(est(t) - mid) <= 25).sort((a, b) => Math.abs(est(a) - mid) - Math.abs(est(b) - mid));
          const exact = allowed.filter((t) => measured[t] && measured[t].amount >= lo && measured[t].amount <= hi);
          const preferRepeat = !shape.mustBeNew[i] && Math.random() < 0.5;
          const order = [...P.shuffle(exact.filter((t) => !preferRepeat || repeats.includes(t))), ...P.shuffle(exact), ...byDist(allowed)];
          for (const t of [...new Set(order)].slice(0, failed ? 0 : 14)) {
            const r = await probe(t);
            if (r.amount >= lo && r.amount <= hi) {
              chosen = { destination: t, ...r };
              break;
            }
          }
        }
        if (!chosen) failed = true;
        else {
          chosen.isNew = !usedBefore.has(chosen.destination);
          trips.push(chosen);
          sum += chosen.amount;
        }
      }
      if (!failed && sum >= P.RULES.totalMin && sum <= P.RULES.totalMax && trips.some((t) => t.isNew)) plan = trips;
    }
    if (!plan) throw new Error(`Could not find a combination of destinations that adds up to ${P.RULES.totalMin}–${P.RULES.totalMax} €. Try again, or add towns to data/destinations.json.`);

    const { dates, note } = P.pickDates(ym, plan.length);
    plan.forEach((t, i) => (t.date = dates[i]));
    plan.sort((a, b) => a.date.localeCompare(b.date));
    const total = plan.reduce((s, t) => s + t.amount, 0);

    console.log(`\nPlan for group ${gName}:`);
    for (const t of plan) console.log(`  ${t.date}  LAYER8 ⇄ ${t.label.padEnd(34)} ${String(t.km).padStart(7)} km  ${eur(t.amount).padStart(9)}  ${t.isNew ? 'NEW' : 'visited before'}`);
    console.log(`  Total: ${eur(total)}`);
    if (note) console.log(`\n  Note: ${note}`);

    if (args.dryRun) {
      console.log('\nDry run: nothing saved. (Distances were cached in data/measured.json.)');
      await page.goto(F.GROUPS_URL);
      return;
    }

    // --- Create the drafts -----------------------------------------------------
    if (!group) {
      group = { href: await F.createGroup(page, gName) };
      console.log(`Created draft group ${gName}.`);
    }
    for (const [i, t] of plan.entries()) {
      console.log(`Saving trip ${i + 1}/${plan.length}: ${t.date} → ${t.label}`);
      await saveTrip(page, group.href, t, t.label);
      history.push({ month: gName, date: t.date, destination: t.destination, label: t.label, km: t.km, amount: t.amount });
      writeJson('history.json', history);
    }

    console.log(`\nSaved ${plan.length} draft expenses, ${eur(total)}, in group ${gName}.`);
    const problems = await fixAndVerify(page, group.href, ym, plan.length, history);
    await page.goto(F.BASE + group.href);
    console.log('\nNothing was sent. Review the group in Factorial and send it yourself.');
    if (problems.length) process.exitCode = 1;
  } finally {
    rl.close();
    await browser.close(); // detaches only; the Edge window stays open
  }
}

main().catch((e) => {
  console.error('\nERROR: ' + e.message);
  process.exit(1);
});
