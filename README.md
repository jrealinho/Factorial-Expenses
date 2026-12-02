# Factorial mileage expenses

Creates the month's mileage ("Quilometragem") expenses in Factorial as **drafts**. It never sends anything for approval; you review the group and send it yourself.

## Run

```powershell
node fill-expenses.js
```

(or double-click `run.cmd`). It opens its own Edge window. The first time, or whenever the session expires, sign in there and press Enter in the terminal.

| Option | What it does |
| --- | --- |
| `--dry-run` | Works out the trips and shows them, saves nothing |
| `--month 2026/12` | A month other than the current one |
| `--trips 2` / `--trips 3` | Force the number of trips |
| `--check` | Only check the month's group and fix date problems |

A normal run saves without asking: use `--dry-run` first if you want a preview.

## Rules it follows

- **Group:** `yyyy/mm`, created if missing. It refuses to touch a group that isn't a draft or that already has expenses.
- **Trips:** 3 trips 2/3 of the time, 2 trips 1/3 of the time. Every trip is a round trip from **LAYER8, Lisboa, Portugal** to a town in Portugal.
- **Amounts:** each trip is at least **15 €** and at most **160 €** (2 trips) or **130 €** (3 trips). The total is **195–203 €**. Amounts are Factorial's own calculation (0,36 €/km).
- **Variety:** at least one destination each month has never been used before (1–2 of them with 3 trips). The others may repeat earlier trips.
- **Dates:** working days from the 2nd of the month up to today. It skips weekends, Portuguese national holidays, Carnival and Lisbon's 13 June.
- **Each expense gets:**
  - cost centre **401 - Shared Resources**, 100%
  - description **Reunião com cliente**
  - internal reference **17-59-UF**

  Then it clicks **Guardar como rascunho** (save as draft).

## The check at the end

After saving, it reopens the group and checks every expense:
- "Alertas" says **Em política**
- the date is a working day in the month
- each amount and the total are within the limits

**Date problems are fixed automatically.** The same trip is saved again on another valid day (one not used yet if possible, never the bad day), the wrong expense is deleted, and the group is checked again. Any other problem is listed with a link for you to look at. Run `--check` at any time to check a group again.

## Gentle on Factorial

- **Spacing:** page loads and address lookups are at least 2,5 s apart.
- **Lookups:** each field triggers one lookup, not one per keystroke.
- **Slow pages:** it waits up to 60 s instead of retrying.
- **Known distances:** distances it already knows are reused from `data/measured.json`, and a run stops after 20 new lookups at most.

## Files

- `data/history.json`: every trip saved, used to keep destinations varied. Edit it freely.
- `data/destinations.json`: the places it can choose from, with rough one-way km from Lisbon. It holds only cities and medium-sized towns, no villages, and only these places are used, new or repeated. Once fewer than 10 never-visited places are left, "new" means not visited in the last 12 months. Add or remove places as you like.
- `data/measured.json`: real distances and amounts Factorial gave for each town (a cache).
- `.edge-profile/`: the Edge profile holding your Factorial sign-in. Don't share it.
- `inspect.js`, `explore.js`: debugging helpers for when Factorial changes its pages.
