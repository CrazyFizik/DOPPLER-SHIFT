# DOPPLER SHIFT

A stealth hunt in space for **GitHub Game Off 2026**. Command *Burevestnik*, a nuclear-powered corvette of the Imperial Fleet, and raid the Royal Fleet across an open sector. No shields, no lasers, no second chances: just your sensors, your torpedoes and the patience to use them. Every echo tells you where they are. Every ping tells them where you are.

The setting is hard science fiction: space warfare in the 22nd century. Imperial and Royal navies play a Great Game around Ceres with scientifically grounded technology. There is no faster-than-light travel and no artificial gravity. Space is vast, so a battle is a problem of detection and targeting.

The jam release uses the ship’s former name, *Kestrel*.

## How the hunt works

- **You are a detached captain.** Command gives you one standing order, such as a survey, a patrol, an escort or an interdiction. You choose how to carry it out. Withdrawal or a new objective needs headquarters' approval. Both fleets keep sailing, trading and reinforcing while you work.
- **Listen first.** ESM hears transmitters and IR sees heat. Both give a bearing without revealing you, but often no range or identity.
- **Transmitting gives you range and gives you away.** Radar SEARCH and fire control sharpen the picture, and every ship listening hears them. Coasting with the drive cut hides the main plume, but not all of your heat.
- **Read the shift.** On NAV and WPN, **RV** shows whether a contact is closing (negative) or opening (positive). **RV EST** means the bridge inferred the radial speed from the track's motion.
- **The plot is an estimate.** Close ships can merge into one contact until the sensors separate them. A lost bearing fades out over ten game minutes. A remembered identity is not a fresh reply.
- **Three kinds of torpedo.** SARH homes on the echo of your fire-control radar, which gives the attack away. ARM homes on the target's own emissions and needs a recent ESM or IR bearing. CMD is steered by your CMS and needs a confirmed position.
- **Defend yourself.** Point defence fires automatically while it has ammunition. **CHAFF** releases radar reflectors and a heat flare to draw a torpedo off.
- **Every manoeuvre spends Δv.** Propellant, stores and repairs come from friendly or neutral stations, tenders or the tug *Bogatyr*, and each refit costs your fleet supplies and credits.
- **Score** comes from completed duties and enemy naval losses you cause. An unjustified hit costs points and fleet credits.
- **The run ends with your crew.** Some hull losses kill the crew at once. Others start an evacuation, and the run ends when it finishes. **NEW RUN [N]** opens a fresh sector.

## Your first commission

1. **Leave New Khiva.** COMM opens on your standing order. Choose **PLOT ON NAV**, confirm **GO TO** and fly out through the gate marked 6,000 km from the harbour. Command then sends your next order.
2. **Plan on ASTRO.** Right-click to start a route and Shift + right-click to add waypoints. For a multi-point route, choose **SEND ROUTE TO NAV**, then **CONFIRM ROUTE** on NAV. The amber arc, ETA and propellant reserve are estimates.
3. **Fly on NAV.** Right-click a destination or add waypoints. **KEEP [K]** flies through the last point; switch it off to arrive at rest, or press **STOP [H]** to brake now.
4. **Build a contact.** Wait for bearings: magenta for ESM, violet for IR. Switch on **RADAR [R]** when you need range and accept being heard.
5. **Attack.** Select a contact on NAV or WPN. A green `RDY` key fires a tube; yellow `NO CHN` means the loaded round cannot be guided to that contact. Check the target before you fire, because merged echoes can pull fire control onto another ship.

## Stations

| Station | What it is for |
|---|---|
| COMM | Standing order, reports, requests to command, port registry, inbox, combat log, sound and the SOS beacon |
| ASTRO | The whole sector: stations, moving berths, trade and route planning |
| NAV | Helm and local chart, contacts and their cards, radar and electronic warfare |
| WPN | Radar scope centred on the ship and the torpedo loaders. Contact selection is shared with NAV |
| ENG | Hull sections, installations, propulsion and power. Damaged installations repair themselves in parallel |

Switching to COMM, ASTRO or ENG sets time to ×1. NAV and WPN set ×60, where one game minute passes each second. The header buttons override the rate until the next station change. A hidden browser tab pauses the game.

## Controls

| Control | Action |
|---|---|
| Left-click | Inspect a mark or select a contact |
| Right-click / Shift + right-click | Set a destination / add a waypoint |
| Right-click a ranged contact on NAV | Start PURSUE immediately. |
| `;` or PURSUE | Set the hold range in whole km. Enter confirms and Esc cancels. |
| WASD, arrows or drag | Pan the chart. **V** follows the ship |
| + / − or wheel | Zoom the chart or change the scope range |
| T / C / H / K | PLOT waypoints / COURSE to one point / STOP / KEEP flying through the last point |
| Q | COAST: cut main thrust and drift |
| R / F | Radar on or off / next radar channel |
| N / X | Moving-target filter / transponder replies |
| J / G / Z | Jammer / false radar targets / one chaff-and-flare kit |
| 1 / 2 / Space | Fire tube 1 or 2 / fire every ready tube |
| E / L / O | Clear stale contacts / hide rocks, debris and decoys / lines to task markers |
| M / B / P / I / U | SETTINGS: flight dynamics, mass law, autopilot, integrator, simulation step |

## Reading the plot

**PURSUE** closes to 1,000 km or holds the current distance if already closer. Right-clicking the same contact again keeps your chosen range. To change it, select the contact and press **PURSUE**. The dashed ring follows the contact estimate. The crosshair marks the nearest point on that ring. Amber shows a draft and white shows the order in force. M8 matches the contact's velocity and coasts on station. The minimum covers the largest fragment radius aboard. If only a bearing or a search area (DATUM) remains, the ship coasts until the next fix. Losing the track ends pursuit.

| Symbol | Meaning |
|---|---|
| Blue circle | Friend |
| Red diamond | Enemy, or a contact that attacked |
| White triangle | Neutral |
| Grey square | Unknown |
| Thin outline / strong outline | ACQ, a new acquisition / TRK, a track with a motion vector |
| Slashed symbol / cross | MIA, contact lost / KIA, confirmed destroyed |

A question mark, as in **ENEMY?**, marks a tentative assessment. **HOSTILE** means the contact has attacked. Yellow RWR bearings warn that you are tracked; red ones mean illumination or an active seeker.

A ship identifies itself as type, pennant and rank: **FS F11 III** is a corvette, ship 11 in group F, rank III by mass. **SETTINGS → KEY PARAMETERS** compares the eight active designs: the Burevestnik corvette, Swift patrol boat, Raven and Raven II patrol ships, Resolute frigate, Herald light cruiser, Pelican merchant and Verny auxiliary.

## Build and run

Run these commands in the folder with the game's `package.json`.

```sh
npm ci
npm run dev        # Start the game in Vite
npm test           # Fast regression suite
npm run build      # Type-check and build into dist/
npm run preview    # Serve the production build
npm run release    # Full tests, lint, build and the itch.io ZIP
```

Every page load generates a new sector. COMM and the loss screen show its seed; add `?seed=N` to the game URL to replay it. **Flight Lab** (`npm run lab`) compares autopilots on the same hull and route. The [test guide](tests/README.md) explains the fast and nightly suites, and the [enum guide](src/ENUMS.md) indexes the domain definitions.

## Release and credits

The Game Off 2026 submission is tagged [game-off-2026](https://github.com/CrazyFizik/DOPPLER-SHIFT/tree/game-off-2026) at [`2103960`](https://github.com/CrazyFizik/DOPPLER-SHIFT/commit/2103960765a0c351085c2ea15f7328fb55fa8d60).

Game design and development by CrazyFizik. [MIT licence](LICENSE) · [Credits](CREDITS.md)

### Atomic Rockets

[Atomic Rockets](https://projectrho.com/public_html/rocket/) by Winchell Chung is the main reference behind the game's spacecraft, engines, heat, detection and space combat. If you build science-fiction worlds or games, read it: it is the best single resource on how spaceships could really work, and it is full of the numbers a designer needs.

### RadarSim

[RadarSim](https://github.com/SpaceEngineerSS/RadarSim) by Mehmet Gümüş is an open-source radar simulator. If you've ever wondered how much to trust a blip, start with [Escort Jamming](https://github.com/SpaceEngineerSS/RadarSim#first-five-minutes). Switch the jammer on and off as two fighters approach and watch what happens to their tracks.

## AI use

AI assisted with code and programming, writing, and testing and debugging. No AI-generated art, music or sound.
