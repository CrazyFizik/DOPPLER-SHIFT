# DOPPLER SHIFT

A stealth hunt in space for **GitHub Game Off 2026**. Command *Burevestnik*, a nuclear-powered corvette of the Imperial Fleet, and raid the Royal Fleet across an open sector. A radar echo tells you whether a contact is closing or opening. The transmission can also reveal you to a listening ship.

The jam release uses the ship’s former name, *Kestrel*.

## Your first patrol

1. **Read COMM.** You start at rest at New Khiva with both radars and the transponder off. The first task names one Royal patrol boat and marks Hunting Zone Alpha on NAV. The circle shows the search area. The boat moves inside it.
2. **Plot an approach on NAV.** Right-click a destination, or press **COURSE [C]** and click once. Shift + right-click adds a waypoint; on a touchpad press **PLOT [T]** and click each waypoint (any other key ends PLOT). KEEP starts on, so the autopilot flies through the final point. Switch KEEP off to arrive at rest, or order STOP to brake now. The clock starts at ×60. Press **1** for real time while learning the instruments.
3. **Build a contact.** ESM hears transmitters and IR sees heat. Both can give you a bearing before you know the range. RADAR on NAV switches on search and fire control together. Bearing colour shows the sensor: magenta for ESM, violet for IR. Click a symbol, bearing or CONTACTS row to inspect it. Radial speed is labelled **RV** on the NAV contact card and **Vr** on WPN. A negative value means the contact is closing and a positive value means it is opening. Symbol colour and shape show the affiliation your ship has observed.
4. **Choose a target on NAV or WPN.** With fire control enabled, it follows a selected ranged track eligible for LOCK. FAST uses your ranged track for midcourse updates. A LOCK also supports its terminal semi-active mode. ARM can engage a transmitting contact on an ESM bearing. SALVO fires eligible ready tubes. WPN also lets you choose a loader and fire an individual tube. Point defence engages incoming torpedoes automatically while it has ammunition.

### The rest of the run

After the main tasks in a round close, a 30-minute ship-time interval precedes the next orders. Later rounds can include lone searchers and escorted convoys. Neutral traders may generate identification tasks. Hostile kills and completed tasks earn score, and civilian losses incur a fine. Royal ships report encounters and send SOS calls. As kills mount, divisions and battle groups can join the hunt.

To restock, return to within **500 km** of New Khiva at **under 0.3 km/s**. COMM shows **RESTOCKING** while hydrogen, torpedoes, decoy kits and point-defence ammunition replenish over time. Far from the base, **SUPPLY** and **REPAIR** on COMM ask Fleet Command for a tender. It meets you 1,000 km towards New Khiva, and the wait grows with your distance from the base. Hold inside its circle at under 0.3 km/s to be restocked or repaired. **SOS** (press twice) calls on the open channel: every ship, the Royal Fleet too, learns where you are. When Burevestnik is destroyed, the loss screen shows survival time, score, kills and tasks completed. **NEW RUN [N]** opens a fresh sector.

## Bridge controls

NAV and WPN share contact selection. NAV puts orders beside a pannable chart. WPN keeps its radar scope centred on the ship. ENG shows the ship schematic, damage and remaining propellant. COMM holds your orders as messages, Fleet Command requests (SUPPLY, REPAIR, SOS), sector bulletins, the combat log and the hit-sound switch. Click a station tab, or focus the tab strip with Tab and use Left/Right to change stations.

| Control | Action |
|---|---|
| Right-click / Shift + right-click | NAV sets a destination / appends a waypoint. On WPN right-click sets a fly-through course. |
| Left-click | Select a contact on either display or in CONTACTS. |
| WASD, arrows, or drag with any button | Pan NAV. **V** centres the view on your ship and resumes following. |
| + / − or wheel | Change the NAV zoom or WPN scope range. |
| T / C / H / K | PLOT: each click adds a waypoint / COURSE: the next click sets the destination / STOP: brake to a stop / KEEP: fly through the final waypoint. |
| R | Toggle both radars on NAV or the search radar alone on WPN. |
| L / F | WPN fire-control radar / next radar channel. |
| N / X | Toggle the moving-target filter / transponder replies. |
| J / G / Z | Toggle the jammer / transmit false radar targets / deploy one chaff-and-flare kit. |
| E | Clear dead-reckoned contacts and last-known positions (DR and DATUM). |
| O | Show or hide MARKS: guide lines from your ship to every task mark and to New Khiva, with bearing and range. |
| Space | Fire a salvo at the selected contact. |
| 1 / 2 | Run at ×1 / ×60. The simulation freezes while the browser tab is hidden. |
| M / B / P / I | Open the dynamics, mass law, pilot or integrator list in SETTINGS. |

## Build and run

Run these commands in the folder containing the game's `package.json`.

```sh
npm ci
npm run dev        # Start the game in Vite
npm test           # Run the Vitest suite
npm run build      # Type-check and build the game into dist/
npm run preview    # Serve the production build
npm run release    # Test, build and write release/doppler-shift-<major>.<minor>.<build>.zip for itch.io
```

**Flight Lab** compares autopilots on the same hull and route. Open it with `npm run lab`. To serve a production build of the lab, run `npm run build:lab` followed by `npm run preview:lab`. The two builds have separate output directories. The game ZIP contains `dist/` with `index.html` at the archive root. Its build number is the repository's commit count; major and minor come from `package.json`.

Ship blueprints, radar and EW sets, point defence, torpedoes and name pools are editable in [data/](data/). The app checks them on load and bundles them into production builds.

## Release and credits

The Game Off 2026 submission is tagged [game-off-2026](https://github.com/CrazyFizik/DOPPLER-SHIFT/tree/game-off-2026) at commit `2103960765a0c351085c2ea15f7328fb55fa8d60`.

Game design and development by CrazyFizik. [MIT licence](LICENSE) · [Credits](CREDITS.md)

## AI use

AI assisted with code and programming, writing, and testing and debugging. No AI-generated art, music or sound.
