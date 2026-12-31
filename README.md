# DOPPLER SHIFT

A stealth hunt in space for **GitHub Game Off 2026**. Command *Burevestnik*, a nuclear-powered corvette of the Martian Republic, and raid Earth's fleet across an open sector. No shields, no lasers, no second chances: just your sensors, your torpedoes and the patience to use them. Every echo tells you where they are. Every ping tells them where you are.

## How the hunt works

Listen for radio traffic and look for engine heat. Once you have a bearing, you can use radar to measure range. The other ship can hear the ping. The Doppler shift tells you whether the contact is closing (**RV** below zero) or pulling away (**RV** above zero).

Fleet Command sets your objective. You choose the route and when to break radio silence. Every burn costs propellant, so leave enough to brake or return for supplies.

## Your first commission

1. [Start the game](https://crazyfizik.itch.io/doppler-shift) and read **DEPART / NEW KHIVA** on **COM**.
2. Choose **PLOT ON NAV**, then **CONFIRM GO TO**. The autopilot flies you through the departure gate and reports to Fleet Command.
3. Open **COM** for your next order. **SHOW ON MAP** lets you inspect the destination before you commit to a course.

## Battle Stations

| Station | Keys | What you can do |
|---|---|---|
| **NAV** · Navigation | Alt+1 | Fly the ship, plot waypoints, pursue contacts and fire loaded torpedoes. |
| **WPN** · Weapons | Alt+2 | Work the radar scope, inspect signals, load and fire each tube and monitor point defence. |
| **ENG** · Engineering | Alt+3 | Inspect hull sections, power, propulsion and repairs. Switch equipment on or off. |
| **COM** · Communications | Alt+4 | Read orders and radio traffic, file reports, request support, check cargo and call for rescue. |
| **MAP** · Sector map | Alt+5 | Inspect ports, orbits and traffic. Plan a route and send it to NAV for approval. |

## Controls

Time runs at **×60** on NAV and WPN, an hour in a minute, and at **×1** on ENG, COM and MAP. The header shows the rate beside the clock. **SETTINGS** holds the palette, sound and effects. **Esc** closes it. With a station tab focused, ← / → cycle through stations and Home / End jump to NAV / MAP.

### Navigation

| Station | Button or gesture | Key | Action |
|---|---|---|---|
| NAV, MAP, WPN | + / − or wheel | + / − | Zoom the chart or change radar range. |
| NAV, MAP | Drag | WASD or arrows on NAV | Pan the chart. |
| NAV | CENTER SHIP | V | Follow your ship. Pan to release it. |
| NAV | OBJ / LANES | O for OBJ | Toggle lines to objectives or show trade lanes and orbits. |
| NAV | Right-click empty space | — | Fly to that point immediately. |
| WPN | Right-click empty space | — | Set course and speed. The middle ring is cruise speed, half of it is half speed, our own symbol is STOP. The ship keeps the course. |
| NAV | COURSE | C | Set a destination with the next left-click. |
| NAV | PLOT | T | Add a waypoint with each left-click. Shift+right-click also appends a point. |
| NAV | KEEP | K | Fly through the final point. Switch off to arrive at rest. |
| NAV | STOP / COAST | H / Q | Brake to a stop or cut thrust and drift. |
| NAV, WPN | Right-click a ranged contact | — | Pursue at 1,000 km, or hold the current distance if closer, subject to the safety minimum. |
| NAV | PURSUE | `;` | Set a hold range in km. **CONFIRM** (Enter) accepts it. **CANCEL** (Esc) keeps the current order. |

### Planning on MAP

- **SECTOR** shows the whole sector. **ORBITS** centres on the stations around Ceres.
- For one destination, click a point and choose **SEND TO NAV**.
- For a route, use **SET** (right-click) and **ADD** (Shift+right-click). Edit with **UNDO** or **CLEAR**, then choose **SEND ROUTE TO NAV**.
- On NAV, choose **CONFIRM GO TO**, **CONFIRM ROUTE** or **CANCEL**. Confirming a plan from COM or MAP switches KEEP off.

### Sensors and weapons

Select a contact on the chart, scope or **CONTACTS** list. Use ↑ / ↓ in the list. NAV and WPN share the selection. Check **IFF** before firing.

| Button | Key | Action |
|---|---|---|
| RADAR | R | Toggle search and fire control. Select a ranged contact to request a lock. |
| MTI / XPDR | N / X | Filter radar clutter or toggle transponder replies. |
| JAM / DRFM | J / G | Jam with noise or transmit false radar returns. |
| CHAFF | Z | Release radar and infrared decoys on both sides. |
| VE | L | Hide known rocks, debris, decoys and lost contacts. Selected and locked tracks stay visible. |
| CLR | E | Clear DR and DATUM positions and confirmed wrecks. |
| Tube 1 / 2 | 1 / 2 | Fire that tube when its **RDY** button is enabled. |
| SALVO | Space | Queue all eligible ready tubes. Launches are one game minute apart. |
| CH · WPN | F | Change radar channel. |
| HIST · WPN | 0 | Switch between live emissions and the strongest recorded spectrum for the selected contact. |

On **WPN**, set **RANGE** and toggle **ECHOES** or **VECTORS**. Use the loader beside each tube to choose a torpedo. **DUAL** needs a lock to launch and can use its own radar if illumination stops. **ARM** searches for radio or heat along a bearing. Both start on the bearing you give them and track signals on their own. **CMD** needs a position and is the only torpedo that receives target updates from your ship.

### Fleet and ship

- **COM reports** · Report a **CONTACT** or mark it **LOST**. Send **COMPLETE** to submit your evidence. **DAMAGE**, **WINCHESTER** and **READY** report hull damage, an empty torpedo magazine and readiness for orders.
- **COM requests** · Use **NEARBY**, **RETASK**, **SUPPORT** or **WITHDRAW** to request new instructions or help. **SUPPLY** and **REPAIR** arrange a rendezvous. **SOS** broadcasts your position publicly to call a rescue tug.
- **PORT REGISTRY** · **VERIFY** checks a cargo manifest. **DIVERT** can turn back a nearby, unprotected ship on a confirmed enemy charter.
- **ENG** · Select a section or fitting and use ↑ / ↓ to inspect the others. Use **ON** or **OFF** to switch available equipment.
- **Loss screen** · Choose **NEW RUN** or press **N** for a fresh sector.

## Contact symbols and warnings

| Mark | Meaning |
|---|---|
| Blue ○ / white △ | Friendly / neutral |
| Red ◇ / grey □ | Enemy or attacker / unknown |
| Bare × | Predicted position (**DR**) or last known position (**DATUM**) |
| One slash through a ship | **MIA** means the ship went silent after a hit and shows no drive plume. |
| Two slashes through a ship | **KIA** means destruction was confirmed. |
| Dashed ring and crosshair | PURSUE hold range and approach point. Amber previews the order. White shows the active order. |

**IFF** shows allegiance. A question mark means the assessment is tentative. **HOSTILE** flags an attributed attack. **RV EST** means the bridge inferred radial speed from the contact’s motion.

**LCD** shows how well you hold the contact. **TEN** is an unconfirmed return. **BRG** gives direction only. **ACQ** gives a first position. **TRK** means a steady track. In **PSV** the bearing is still live and the range is estimated. **LOST** means the estimate has expired.

Watch the warning lamps. **SIGNAL** means a radar has swept you, **LOCK** means it is tracking you and **LAUNCH** warns that a torpedo is being guided at you. **PDS** lights when your own point defence fires.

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

Every page load generates a new sector. SETTINGS and the loss screen show its seed. COPY LINK in SETTINGS gives an address that opens the same sector, or add `?seed=N` to the game URL. SETTINGS also holds the GREEN and AMBER palettes and a switch for each screen effect. 

## Release and credits

The Game Off 2026 submission is tagged [game-off-2026](https://github.com/CrazyFizik/DOPPLER-SHIFT/tree/game-off-2026) at [`2103960`](https://github.com/CrazyFizik/DOPPLER-SHIFT/commit/2103960765a0c351085c2ea15f7328fb55fa8d60).

Game design and development by CrazyFizik. [MIT licence](LICENSE) · [Credits](CREDITS.md)

### Atomic Rockets

[Atomic Rockets](https://projectrho.com/public_html/rocket/) by Winchell Chung is the main reference behind the game's spacecraft, engines, heat, detection and space combat. If you build science-fiction worlds or games, read it: it is the best single resource on how spaceships could really work, and it is full of the numbers a designer needs.

### RadarSim

[RadarSim](https://github.com/SpaceEngineerSS/RadarSim) by Mehmet Gümüş is an open-source radar simulator. If you've ever wondered how much to trust a blip, start with [Escort Jamming](https://github.com/SpaceEngineerSS/RadarSim#first-five-minutes). Switch the jammer on and off as two fighters approach and watch what happens to their tracks.

## AI use

AI assisted with code and programming, writing, and testing and debugging. No AI-generated art, music or sound.
