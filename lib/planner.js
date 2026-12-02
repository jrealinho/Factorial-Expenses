// Pure planning logic: which month, which days, how many trips, target amounts.
const RULES = {
  totalMin: 195,
  totalMax: 203,
  tripMin: 15, // every trip at least this much
  tripMax: { 2: 160, 3: 130 }, // and at most this, depending on how many trips
  threeTripChance: 2 / 3,
  eurPerKm: 0.36,
};

const rand = (a, b) => a + Math.random() * (b - a);
const randInt = (a, b) => Math.floor(rand(a, b + 1));
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(0, i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const pad = (n) => String(n).padStart(2, '0');

// "2026/12" for the current month unless overridden.
function resolveMonth(arg, today = new Date()) {
  if (arg) {
    const m = /^(\d{4})[/-](\d{1,2})$/.exec(arg);
    if (!m) throw new Error(`--month must look like 2026/12 (got ${arg})`);
    return { year: Number(m[1]), month: Number(m[2]) };
  }
  return { year: today.getFullYear(), month: today.getMonth() + 1 };
}

const groupName = ({ year, month }) => `${year}/${pad(month)}`;

// Easter Sunday (Gregorian, anonymous algorithm).
function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

// Portuguese national holidays + Carnival + Lisbon's municipal holiday (Santo António), as "MM-DD".
function holidays(year) {
  const fixed = ['01-01', '04-25', '05-01', '06-10', '06-13', '08-15', '10-05', '11-01', '12-01', '12-08', '12-25'];
  const e = easter(year);
  const shift = (n) => {
    const d = new Date(e);
    d.setDate(d.getDate() + n);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  // Carnival (-47), Good Friday (-2), Easter (0), Corpus Christi (+60)
  return new Set([...fixed, shift(-47), shift(-2), shift(0), shift(60)]);
}

const isWorkingDay = (year, month, d) => {
  const wd = new Date(year, month - 1, d).getDay();
  return wd !== 0 && wd !== 6 && !holidays(year).has(`${pad(month)}-${pad(d)}`);
};

// Working days from the 2nd up to today (for the current month): no weekends,
// no holidays, so Factorial doesn't flag them. `exclude` = day numbers to skip.
function candidateDays({ year, month }, today = new Date(), exclude = []) {
  const last = new Date(year, month, 0).getDate();
  const isCurrent = today.getFullYear() === year && today.getMonth() + 1 === month;
  if (new Date(year, month - 1, 1) > today) return []; // future month: no trips yet
  const upTo = isCurrent ? today.getDate() : last;
  const days = [];
  for (let d = 2; d <= upTo; d++) if (isWorkingDay(year, month, d) && !exclude.includes(d)) days.push(d);
  return days;
}

function pickDates(ym, n, today) {
  const days = candidateDays(ym, today);
  if (days.length === 0) throw new Error(`No working days between the 2nd and today in ${groupName(ym)} yet (weekends and holidays are skipped). Run it later in the month.`);
  const pool = shuffle(days);
  const picked = Array.from({ length: n }, (_, i) => pool[i % pool.length]); // repeats a day only if the month has fewer working days than trips
  const note = days.length < n ? `Only ${days.length} working day(s) available, so some trips share a date.` : null;
  return { dates: picked.map((d) => `${ym.year}-${pad(ym.month)}-${pad(d)}`), note };
}

// Number of trips and which of them must go to a never-visited destination.
function tripShape(forceTrips) {
  const n = forceTrips || (Math.random() < RULES.threeTripChance ? 3 : 2);
  const newCount = n === 2 ? 1 : randInt(1, 2);
  const newIdx = new Set(shuffle([...Array(n).keys()]).slice(0, newCount));
  return { n, mustBeNew: [...Array(n).keys()].map((i) => newIdx.has(i)) };
}

// Target for trip i given what is already chosen; null means "fill the remainder exactly".
// Random amount within the per-trip limits, leaving a remainder the later trips can still cover.
function targetFor(i, n, chosenSum) {
  if (i === n - 1) return null;
  const max = RULES.tripMax[n];
  const left = n - i - 1;
  const rem = (RULES.totalMin + RULES.totalMax) / 2 - chosenSum;
  const lo = Math.max(RULES.tripMin, rem - max * left);
  const hi = Math.min(max, rem - RULES.tripMin * left);
  return rand(lo, hi);
}

// Can `rem` euros still be covered by `left` trips within the limits?
function feasible(rem, left, n) {
  if (left === 0) return rem >= 0;
  return rem >= RULES.tripMin * left && rem <= RULES.tripMax[n] * left;
}

module.exports = { RULES, rand, randInt, shuffle, pad, resolveMonth, groupName, candidateDays, holidays, isWorkingDay, pickDates, tripShape, targetFor, feasible };
