# DOPPLER SHIFT

A stealth hunt in space for **GitHub Game Off 2026**. Command *Burevestnik*, a nuclear-powered corvette of the Imperial Fleet, and raid the Royal Fleet across an open sector. A radar echo tells you whether a contact is closing or opening. The transmission can also reveal you to a listening ship.

The jam release uses the ship’s former name, *Kestrel*.

## Your first patrol

1. **Read the briefing on COMM.** You start at rest at New Khiva with both radars and the transponder off. Time starts at ×1. The first task names one Royal patrol boat and marks Hunting Zone Alpha on NAV. The circle has a radius of 800 km and its centre lies 2,500–3,500 km from New Khiva.
2. **Plot an approach on NAV.** Right-click a destination, or press **COURSE [C]** and click once. To add waypoints, use Shift + right-click or activate **PLOT [T]** and click each point. Press **T** again to leave PLOT. **KEEP [K]** starts on, so the autopilot flies through the final point. Switch KEEP off to arrive at rest, or use **STOP [H]** to brake now. Opening NAV sets time to ×60.
3. **Build a contact.** ESM hears transmitters and IR sees heat. Both can give you a bearing before you know the range. RADAR on NAV switches on search and fire control together. Bearing colour shows the sensor: magenta for ESM, violet for IR. Click a symbol, bearing or CONTACTS row to inspect it. Radial speed is labelled **RV** on the NAV contact card and **Vr** on WPN. A negative value means the contact is closing and a positive value means it is opening. Symbol colour and shape show the affiliation your ship has observed.
4. **Choose a target on NAV or WPN.** Fire control follows an eligible selected ranged track within its own range. FAST uses ranged track updates in flight and can home on fire-control illumination near the target. An ESM-only bearing needs ARM. Both torpedoes can launch on an IR bearing and use their infrared seekers. A yellow tube key means its loaded weapon has no firing channel to that contact. SALVO fires eligible ready tubes. WPN lets you choose a loader for each tube. Point defence engages incoming torpedoes automatically while it has ammunition.

### The rest of the run

After the main tasks in a round close, the next orders arrive after 15 minutes of game time. Hunting zones and Royal search patrols use the commissioned Swift, Raven and Resolute designs. Neutral traders may generate identification tasks. Hostile kills and completed tasks earn score. A torpedo burst that strikes a non-hostile ship costs 100 points. A civilian loss costs another 500 points. Royal ships report encounters and send SOS calls; further patrols can join the hunt as kills mount. Heavy convoys and capital groups are deferred while their designs are developed.

- **New Khiva.** Hold less than 500 km from the base at under 0.3 km/s. COMM shows **RESTOCKING** while propellant, torpedoes, decoy kits and point-defence ammunition replenish over time.
- **Tenders.** Beyond 1,000 km from New Khiva, use **SUPPLY** to request stores or **REPAIR** to request hull and equipment repairs. The rendezvous is fixed 1,000 km towards New Khiva from your position at the time of the request. Wait for the tender, then get inside its 500 km circle at under 0.3 km/s.
- **SOS.** One press on COMM launches *Bogatyr*. The beacon keeps the transponder answering and broadcasts your position on the open channel, including to the Royal Fleet. The tug follows your drift and fills your tank on contact. If repairs are needed, the tug completes them after 30 game minutes alongside. The tug itself can be tracked and attacked.
- **Loss.** The loss screen shows survival time, score, kills and tasks completed. **NEW RUN [N]** opens a fresh sector.

## Bridge controls

NAV and WPN share contact selection. NAV puts orders beside a pannable chart. WPN keeps its radar scope centred on the ship. ENG shows subsystem condition by section, propulsion and power. A **REACTOR SCRAM** cuts thrust and normal ship power until the drive restarts. The battery-backed SOS remains available on COMM, alongside orders, Fleet Command requests, bulletins and the combat log. Click a station tab, or focus the tab strip with Tab and use Left/Right to change stations.

| Control | Action |
|---|---|
| Right-click / Shift + right-click | NAV sets a destination / appends a waypoint. On WPN right-click sets a fly-through course. |
| Left-click | Select a contact on either display or in CONTACTS. On NAV, an active COURSE or PLOT tool takes the plot click. |
| WASD, arrows, or drag with any button | Pan NAV. **V** toggles following and centres the view when it turns following on. |
| + / − or wheel | Change the NAV zoom or WPN scope range. |
| T / C / H / K | PLOT: each click adds a waypoint / COURSE: the next click sets the destination / STOP: brake to a stop / KEEP: fly through the final waypoint. |
| R | Toggle both radars on NAV or the search radar alone on WPN. |
| L / F | WPN fire-control radar / next radar channel. |
| N / X | Toggle the moving-target filter / transponder replies. |
| J / G / Z | Toggle the jammer / transmit false radar targets / deploy one chaff-and-flare kit. |
| E | **CLR** removes dead-reckoned contacts, last-known positions and KIA wreck entries. |
| O | **OBJ** toggles lines to task markers and New Khiva, with bearing and range. |
| Space | Fire a salvo at the selected contact. |
| 1 / 2 | Fire tube 1 or 2 at the selected contact when the tube is ready and can engage it. |
| ×1 / ×60 buttons | Set the speed of game time from the bridge header. |
| M / B / P / I | Open the dynamics, mass law, pilot or integrator list in SETTINGS. |
| U | Open **SIMULATION STEP** in SETTINGS and choose 1 s (default) or 1/60 s (fine). The current run and elapsed time carry over. |

Changing stations sets time to ×1 on COMM and ×60 on NAV, WPN and ENG. Use the header buttons to change that rate until the next station change. A hidden browser tab freezes the simulation.

## Build and run

Run these commands in the folder containing the game's `package.json`.

```sh
npm ci
npm run dev        # Start the game in Vite
npm test           # Fast regression suite
npm run test:precommit # Fast tests and production type-check/build
npm run test:nightly   # Long simulation replays and parameter matrices
npm run test:all       # Both suites; required before release
npm run build      # Type-check and build the game into dist/
npm run preview    # Serve the production build
npm run release    # Full tests, build and release/doppler-shift-<major>.<minor>.<build>.zip for itch.io
```

**Flight Lab** compares autopilots on the same hull and route at a fixed 1/60 s step. Open it with `npm run lab`. To serve its production build, run `npm run build:lab` followed by `npm run preview:lab`.

For source changes, the [domain enum guide](src/ENUMS.md) indexes definitions, explains their meanings and records the rules for stable serialized values and typed callers.

The [test guide](tests/README.md) explains the fast/nightly split, coverage and
when to run the complete suite. Long replays remain executable regression tests.

`npm run zip` packages the existing `dist/` with `index.html` at the archive root. The version uses the major and minor values from `package.json` and the commit count of the checkout where the ZIP is built. Changes in the app folder add a `-dirty` suffix. A source archive without Git history uses `nogit` in place of the build number.

The active catalogue has six projects: Burevestnik corvette, Swift patrol boat, Raven patrol ship, Resolute frigate, Pelican merchant and Verny auxiliary (the tug *Bogatyr*). Open **SETTINGS → KEY PARAMETERS** to compare their equipment and look up type codes and pennant groups. On the bridge, **FS · F11 · III** identifies a corvette, ship 11 in group F, rank III by registered mass. Each ship takes its engine, fuel, section layout and stores from its blueprint. [Ship register](data/ships.json) · [Hull layouts](data/hullLayouts.json) · [Equipment catalogues](data/)

## Release and credits

The Game Off 2026 submission is tagged [game-off-2026](https://github.com/CrazyFizik/DOPPLER-SHIFT/tree/game-off-2026).

Game design and development by CrazyFizik. [MIT licence](LICENSE) · [Credits](CREDITS.md)

## AI use

AI assisted with code and programming, writing, and testing and debugging. No AI-generated art, music or sound.
