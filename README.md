# DOPPLER SHIFT

A stealth hunt in space, for **GitHub Game Off 2026** (theme **SHIFT**). You command the corvette *Kestrel* of the Imperial Fleet, a nuclear rocket that only thrusts along its axis, and raid the Royal Fleet. Sensors are the game: radar finds the enemy and gives you away; passive sensors stay quiet but know less. The Doppler shift of every echo tells you whether a contact is closing or opening.

## How to play

The run starts quiet at Arrival Anchorage. **COMMUNICATIONS** lists your tasks; the NAV plot marks the hunting zones where Royal patrol boats work. Find them, identify them, destroy them. Each kill makes the Royal Fleet answer harder: searchers come to the fights their ships report, then destroyer divisions, battle groups and finally the Home Fleet. Convoys of colliers cross the sector under destroyer escort. Traders pass through too: you can fire on anyone, but a civilian destroyed costs a fine. The run ends when Kestrel is lost. Hold station slowly at the anchorage to restock.

- **Contacts** go from ACQ (acquiring) to TRK (tracked, the only ones with a velocity vector), PSV (held by passive bearings), DR (dead reckoning, a moving cross) and DATUM (where it was last). **CLEAR** forgets DR and DATUM contacts.
- **Radar** gives range but every receiver hears it farther than it sees. **ESM** and **IR** give bearings only. A Royal ship under fire calls SOS on the open radio, and its friends come.
- **Torpedoes:** FAST rides your fire-control LOCK, then its own seeker; ARM homes on a radar or jammer and needs no range. Each tube has its own loader; set it on WPN.
- **Point defence** engages incoming torpedoes on its own. Chaff, the jammer and the DRFM break a seeker's or a radar's hold.

## Controls

Every key has a button with its label on screen.

| Key | Action |
|---|---|
| Right click | Fly to a point (Shift + right click adds a waypoint) |
| Left click | Select a contact (also on the RWR bearings) |
| W A S D, arrows | Pan the plot · **V** centre on Kestrel |
| + / − , wheel | Zoom |
| C / H / K | Coast / stop / show course |
| Space | SALVO: fire every ready tube at the selected track |
| R / L | Radar / fire-control radar |
| F / N | Radar channel / moving-target filter |
| X | Transponder (IFF reply) |
| J / G / Z | Jammer / DRFM false targets / chaff and flare |
| E | CLEAR dead-reckoned and datum contacts |
| 1 / 2 | Time ×1 / ×60 (one game minute per second) |
| M / B / P / I | Settings: dynamics, mass law, autopilot, integrator |

Stations: **NAV** (plot and helm), **WPN** (radar scope, tubes and loaders), **ENG** (ship schematic and damage), **COMMUNICATIONS** (tasks, bulletins, combat log). Tab and the arrow keys switch stations.

## Build and run

```
npm install
npm run dev        # development server
npm test           # tests
npm run release    # tests, production build, release/doppler-shift.zip for itch.io
```

Blueprints, component sets and ship names are editable JSON in `data/`; they are checked on load.

## Release

Game Off 2026 submission: tag `game-off-2026`, commit `2103960765a0c351085c2ea15f7328fb55fa8d60`.

## Licence and credits

MIT licence ([LICENSE](LICENSE)). Game Design and Development: CrazyFizik.
