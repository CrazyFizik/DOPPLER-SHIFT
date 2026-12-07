# Domain enum guide

Every enum name starts with **e** followed by its domain name in PascalCase, for example `eIntegrationMethod`. Enums define the game's closed sets of named values. Start here to find a definition, then use its member comments for the exact meaning. Dependency-free definition modules sit in their owning domains; this document is an index, not a runtime import barrel.

## Definition modules

| Module | Responsibility |
|---|---|
| [sim/ship/enums.ts](sim/ship/enums.ts) | Commissioned ships, fleet roles, affiliation, installed equipment and naming. |
| [sim/ship/designEnums.ts](sim/ship/designEnums.ts) | Numeric design-study estimates; separate from commissioned classifications. |
| [sim/flight/enums.ts](sim/flight/enums.ts) | Hull model selection, pilots, fuel feasibility and order status. |
| [sim/physics/enums.ts](sim/physics/enums.ts) | Numerical integration methods. |
| [sim/sensors/enums.ts](sim/sensors/enums.ts) | Signatures, observations, tracking, identification and damage assessment. |
| [sim/weapons/enums.ts](sim/weapons/enums.ts) | Seeker modes, guidance and disarm reasons. |
| [sim/ai/enums.ts](sim/ai/enums.ts) | Fleet-command group assignments. |
| [sim/enums.ts](sim/enums.ts) | Simulation-wide RNG stream purposes. |
| [game/enums.ts](game/enums.ts) | Sector missions, support services, duel results and bridge reports. |

## Using and changing enums

- Import a value from its owning module, for example `import { eSide, eRelation } from './sim/ship/enums'`. Use `eSide.Blue` in code; its serialized value remains `"blue"`.
- Use `import type` only when a symbol appears exclusively in a type annotation. An enum used in an initializer, comparison or computed key needs a runtime import.
- Give every member an explicit stable value. Changing a serialized string also affects JSON data, CSS attributes, UI controls, reports or saved research fixtures that use it.
- Use enum members in domain comparisons and enum-keyed tables: `{ [eRelation.Friendly]: value } satisfies Record<eRelation, Value>`. Exhaustive tables should cover the entire enum without a type assertion.
- At text/JSON boundaries, validate before accepting a value. `checkOneOf` in [data.ts](sim/data.ts) accepts `Object.values(eFleetClass)`; Flight Lab finds a selected value in the allowed enum/list. `value as eSomeEnum` is not validation.
- Keep an explicit ordered list when order is observable: `HULL_SECTIONS`, `PILOT_KINDS`, `INTEGRATION_METHODS`, `COMBAT_SLOTS` and encounter RNG purposes. Reordering RNG purposes changes seeded encounters; reordering a selector can change its numbered shortcuts.
- The design-study enums are numeric. TypeScript adds reverse name mappings to numeric enums, so do not treat their unfiltered `Object.values()` as a list of numeric choices. The gameplay string enums have no reverse mapping.
- When adding an enum, document the domain and any non-obvious members, add it to this index, and inspect runtime import dependencies. Sensor enums live in [sensors/enums.ts](sim/sensors/enums.ts), while [observation.ts](sim/sensors/observation.ts) carries the bearing payload. Both avoid runtime dependencies on the pipelines.

Not every string is an enum value. Keys of editable equipment, radar and torpedo catalogues remain derived from their JSON data. Anonymous tagged payload variants, display text, CSS classes and numeric controls remain their own types. Tests may assert literal strings deliberately to verify serialization or player-facing output.

## Flight and navigation

| Enum and definition | Meaning and stable values |
|---|---|
| [eFlightModelId](sim/flight/enums.ts) | `M1`–`M8` → `m1`–`m8`. Four steering families, each with constant and variable mass. M8 is the game default. |
| [ePilotKind](sim/flight/enums.ts) | `Reactive` → `reactive`, `BangBang` → `bangBang`, `Zem` → `zem`. The control algorithm, independent of the hull model. |
| [eAutopilotTier](sim/flight/enums.ts) | `I`, `II`, `III`. Display grades mapped from the pilot by `AUTOPILOT_TIER`; they are not a second pilot selector. |
| [eIntegrationMethod](sim/physics/enums.ts) | `SemiImplicitEuler` → `semiImplicitEuler` is the calibrated default. `BackwardEuler`, `VelocityVerlet`, `Rk4` serialize as `backwardEuler`, `velocityVerlet`, `rk4` and remain experimental for pilot calibration. |
| [eFuelFeasibility](sim/flight/enums.ts) | `feasible`, `insufficientDeltaV`, `unverified`: whether the route budget certifies the planned leg. |
| [eOrderStatus](sim/flight/enums.ts) | `active`, `done`, `noPropellant`, `insufficientDeltaV`, `unverified`: the order's bridge status. This is distinct from fuel feasibility; a feasible order can still be active. |

## Ships, fleets and equipment

| Enum and definition | Meaning and stable values |
|---|---|
| [eFleetClass](sim/ship/enums.ts) | Exact registered hull class and ship-data key: `patrolCraft`, `boat`, `torpedoBoat`, `fastAttackCraft`, `patrolShip`, `corvette`, `frigate`, `destroyer`, `cruiser`, `lightCruiser`, `battleship`, `battlecruiser`, `carrier`, `auxiliary`, `merchant`. `Merchant` is civilian cargo traffic. `Boat` intentionally retains the historical `boat` key. |
| [eShipTypeCode](sim/ship/enums.ts) | Exact ship designation in IFF: `PC`, `PB`, `PT`, `FAC`, `PG`, `FS`, `FF`, `DD`, `CC`, `CL`, `BB`, `BC`, `CV`, `AA`, `MS`. `MS` identifies a merchant ship. In particular FS is a corvette and FF is a frigate. |
| [ePennantFamily](sim/ship/enums.ts) | Numbering families `P`, `F`, `D`, `C`, `R`, `A`, `M` (merchant). Several exact ship types share a family; a pennant is the family letter plus the assigned number. |
| [eRank](sim/ship/enums.ts) | Registered mass rank, serialized as `I`, `II`, `III`, `IV`. `rankOf` defines the thresholds; rank I is the largest band. |
| [eService](sim/ship/enums.ts) | `Independent` → `independent`, `Formation` → `formation`: the type's usual deployment/support pattern. |
| [eHullType](sim/ship/enums.ts) | `Starship` → `starship`, `Starcruiser` → `starcruiser`: the scale used for name selection. |
| [eNavy](sim/ship/enums.ts) | `Imperial` → `imperial`, `Royal` → `royal`: which design catalogue to select from. |
| [eCombatSlot](sim/ship/enums.ts) | Sector formation role: `smallCraft`, `corvette`, `frigate`, `destroyer`, `cruiser`, `capital`. A slot can accept several exact `eFleetClass` values. |
| [eSide](sim/ship/enums.ts) | Simulation faction: `Blue` → `blue` (Imperial), `Red` → `red` (Royal), `Neutral` → `neutral` (traders). |
| [eRelation](sim/ship/enums.ts) | Observer-relative affiliation: `friendly`, `hostile`, `neutral`, `unknown`. Never substitute `eSide.Neutral` for `eRelation.Neutral` just because their strings coincide. |
| [eStandardIdentity](sim/ship/enums.ts) | Observed identity confidence: `PENDING`, `UNKNOWN`, `ASSUMED FRIEND`, `FRIEND`, `NEUTRAL`, `SUSPECT`, `HOSTILE`. Sensors establish this; it is not the hidden true faction. |
| [eStation](sim/ship/enums.ts) | Equipment's functional station: `CMD`, `HELM`, `SENS`, `WEAP`, `ENG`. These codes do not assign named crew or physical watches. |
| [eSection](sim/ship/enums.ts) | Shadow-shield hull zones in `HULL_SECTIONS` order: `Bow` → `bow`, `Midships` → `mid`, `Stern` → `stern`. |
| [eHitSide](sim/ship/enums.ts) | The quadrant a burst came from, logged as `HIT BOW / PORT / STARBOARD / STERN`: `bow`, `port`, `starboard`, `stern`. Both beams strike `mid`. |
| [eShipLoss](sim/ship/enums.ts) | How a ship was lost (`damage-system.md` §3): `reactor` (prompt explosion), `stern` (abandoned, reactor countdown), `split` (bow piece drifts, stern piece countdown), `bow` (crew killed, dark hulk), `derelict` (air ran out). |
| [eCrewStatus](sim/ship/enums.ts) | Crew outcome independent of hull aftermath: `aboard`, `evacuating` (5–15 game minutes after a survivable loss), `evacuated`, `dead` (immediate bow/reactor loss). A terminal own-crew outcome ends the sector run. |
| [eUnitStatus](sim/ship/enums.ts) | Equipment condition: `online`, `damaged` (after a critical failure), `repairing` (the damage control party's job), `offline` (switched off or not fitted), `destroyed`. Power availability is a separate state. |
| [ePowerState](sim/ship/enums.ts) | Ship power summary: `on`, `scram` (drive reactor shut down), `down` (power plant unavailable). SCRAM takes display priority. |
| [ePropulsionCycle](sim/ship/enums.ts) | Fitted drive technology: `nuclear-solid`, `nuclear-open`, `nuclear-closed`, `nuclear-salt-water`, `fusion`. It describes hardware; observed IR evidence remains noisy and separate. |
| [eSizeTag](sim/ship/enums.ts) | Name-catalogue size buckets: `SmallStarShip`, `MediumStarShip`, `LargeStarShip`, `LightStarCruiser`, `HeavyStarCruiser`. `NameGroup` remains a type alias for this enum. |
| [eNameStyle](sim/ship/enums.ts) | `transliterated` or `english`: which spelling set to use. |

## Sensors and contact picture

| Enum and definition | Meaning and stable values |
|---|---|
| [eObjectKind](sim/sensors/enums.ts) | Physical simulation object: `ship`, `asteroid`, `beacon`, `jammerBuoy`, `chaff`, `flare`, `torpedo`, `debris`. This truth classification is distinct from a sensor conclusion. |
| [eBroadcastRole](sim/sensors/enums.ts) | Public radio declaration: `NAV` is a charted navigation transmitter; `SHIP` is a ship declaration. |
| [eSpectralClass](sim/sensors/enums.ts) | IR source family: `ntr`, `fusion`, `chemical`, `flare`, `radiator`. Nuclear and fusion exhaust both support the broader ship hypothesis; these are game spectral families. |
| [eSpectralGroup](sim/sensors/enums.ts) | Aggregated IR evidence: `ship`, `motor`, `flare`. A ship can show either its nuclear plume or its radiators. |
| [eEmitterKind](sim/sensors/enums.ts) | Radio emitter: `radar`, `fc`, `jammer`, `iff`, `xpdr`, `seeker`, `equipment`. `fc` means fire control; `xpdr` means transponder. Equipment leakage is a set of measured frequency lines, without an exposed model or hull ID. |
| [eRangeSensor](sim/sensors/enums.ts) | Ranged measurement provenance: `radar` (our active radar) or `passive` (bistatic radar). |
| [eFireControlMode](sim/sensors/enums.ts) | `OFF`, `STBY`, `TRACK`, `ILLUM`: unavailable/off, enabled without a track, continuous target tracking, or illumination for an in-flight round. Derived from equipment, the held track and fitted guidance priority. |
| [eBearingSensor](sim/sensors/enums.ts) | Bearing measurement provenance: `esm` or `ir`. |
| [eBearingTracking](sim/sensors/enums.ts) | Bearing-only tracking method (`tracker.bearingTracking`): `centroid` (default: gated centroid, groups, glow) or `nearestNeighbour` (kept: nearest neighbour, M of N, Wald). |
| [eBearingFilter](sim/sensors/enums.ts) | Bearing-only smoothing (`tracker.bearingFilter`): `alphaBetaGamma` (default: bearing, rate and acceleration, each derivative once its looks resolve it, then a moving average whose memory follows the intercept's error), `kalman` (option: the same states, its gate the bounded innovation) or `imm` (kept: steady and turning models). |
| [eTrackSource](sim/sensors/enums.ts) | Bridge source lamps: `R` active radar, `P` passive radar, `E` ESM, `I` infrared. |
| [eSensorUnitKey](sim/sensors/enums.ts) | Installed sensor/processing unit: `cms`, `esm`, `irst`, `pcl`. The search and fire-control radars are separate installations. |
| [eTrackStatus](sim/sensors/enums.ts) | Track lifecycle: `tentative`, `confirmed`, `coasting`, `lost`. |
| [eTrackMode](sim/sensors/enums.ts) | What supports the estimate: `TEN`, `ACQ`, `TRK`, `BRG`, `PSV`, `DR`, `DATUM`, `LOST`. Mode is derived from measurements and uncertainty, separately from lifecycle status. |
| [eContactCall](sim/sensors/enums.ts) | Contact-picture call-outs: `new`, `classified`, `identified`, `lost`. |
| [eAssessment](sim/sensors/enums.ts) | Battle-damage evidence: `HIT` observed impact, `MIA` missing after a hit, `KIA` confirmed destruction. |
| [eCategory](sim/sensors/enums.ts) | Classifier conclusion: `VESSEL`, `ORDNANCE`, `DECOY`, `ROCK`, `DEBRIS`. Unresolved/noise evidence does not introduce a hidden truth category. |

## Weapons, encounters and missions

| Enum and definition | Meaning and stable values |
|---|---|
| [eGuidanceMode](sim/weapons/enums.ts) | `semiActive`, `active`, `antiRadiation`, `infrared`, `command`: one enum for midcourse, terminal receivers, AI and display data. Command means a fitted datalink receiver alongside the other receivers; an absent component supplies no guidance. FAST uses `midcourse.mode = semiActive`; no current round fits command guidance. |
| [eGuidanceLaw](sim/weapons/enums.ts) | `proportional` navigation or `pursuit` steering. Distinct from the seeker that supplies its measurements. |
| [ePastEstimate](sim/weapons/enums.ts) | Without a seeker fix after passing the estimate: `seek` turns back toward the estimate, `coast` continues ahead. |
| [eDisarmReason](sim/weapons/enums.ts) | `fuel`, `lost`, `unfound`: why a torpedo ended without a burst. |
| [eStreamPurpose](sim/enums.ts) | Independent seeded RNG consumers: `radar`, `passive`, `esm`, `ir`, `tracker`, `ai`, `ew`, `weapons`, `damage`, `faults`, `fuse`, `events`, `crew`. Crew evacuation uses the appended stream; preserve the existing allocation order. |
| [eGroupRole](sim/ai/enums.ts) | Fleet AI assignment: `hunter`, `patrol` (holds a post: its route's circle), `convoy`. |
| [eFireControlDecision](sim/ai/enums.ts) | Captain's weighted choices: `idle` (no FC task), `track` (a selected contact), `dark` (FC, SEARCH and jammer off). Separate from the physical FC mode and from seeker priority. |
| [eGroupTemplate](sim/ai/enums.ts) | A group's make-up, keyed in [data/groupTemplates.json](../data/groupTemplates.json): `csg` (capital ship group), `squadron` (two to four ships of one class). |
| [eDuelStatus](game/enums.ts) | Historical duel result lifecycle: `active`, `resolving`, `victory`, `defeat`, `mutual-loss`, `disarmed`. A duel result does not terminate the surviving sector. |
| [eMissionKind](game/enums.ts) | Task objective: `navigate`, `hunt`, `convoy`, `strike`, `destroy`, `identify`; Fleet Command's net orders `patrol`, `attack`, `recon`, `rtb`. |
| [eBaseKind](game/enums.ts) | A charted base, keyed in [data/sector.json](../data/sector.json): `fleetBase`, `navalBase`, `outpost` (a picket, no trade), `port` (neutral trade). |
| [eMissionStatus](game/enums.ts) | Task progress: `open`, `done`, `failed`. Separate from the run ending when the lost player ship's crew die or finish evacuation. |
| [eServiceKind](game/enums.ts) | Fleet support request: `supply` or `repair`. |
| [eRadioCall](game/enums.ts) | The player's call up the fleet net (COMM REPORTS), as AI captains report: `contact`, `lost`, `complete`, `damage`, `winchester`, `ready`. |
| [eReportLevel](game/enums.ts) | Bridge report urgency: `warning` (a threat now), `caution` (needs attention), `advisory` (routine). Also the log lines' `data-level` CSS attribute. |
| [eReport](game/enums.ts) | Every bridge log and radio line, keyed to its terse text in [data/reports.json](../data/reports.json), for example `spike`, `vampire`, `reactorScram`, `taskComplete`. [reports.ts](game/reports.ts) checks the file and each text's placeholders on load. |

## Numeric design-study classifications

These definitions live together in [designEnums.ts](sim/ship/designEnums.ts); [designClassification.ts](sim/ship/designClassification.ts) implements their estimation functions. They are design estimates, not the commissioned ship's registry enums. Existing numeric codes and gaps are intentional.

| Enum | Meaning |
|---|---|
| `eDesignShipType` | `None=0`, `Starfighter=1`, `Starship=2`, `Starcruiser=4`: design scale. |
| `eOperatingRange` | `BrownWater=0`, `GreenWater=1`, `BlueWater=2`: operating-range capability index. |
| `eDesignRank` | Numeric ranks `I=1` through `IV=4`; distinct from the registry's Roman-numeral strings. |
| `eDesignSize` | Size-rating thresholds from `None=0` to `Heavy=25000`; `estimateSize` in `designClassification.ts` defines their use. |
| `eDesignFlag` | Numeric designation flags; values preserve their power-of-two layout, with `Y=0`. See each member's role. |
| `eDesignHull` | Numeric hull categories with reserved gaps. |
| `eDesignPrefix` | Numeric design/equipment role codes; distinct from IFF's `eShipTypeCode`. |
| `eOperatingLicense` | `Private=0`, `Military=1`, `Royal=2`. |
| `eDesignRole` | `Patrol=0`, `Escort=1`, `Interceptor=2`, `Destroyer=3`, `Scout=4`, `Support=5`. |

## Finding definitions and callers

From the game directory, `rg -n '^export enum ' src` lists definitions. Search an enum name to find imports and members, for example `rg -n 'eTrackSource' src tests`. Use the IDE's Go to Definition on the enum/member for its owning module and Find All References for typed callers. Serialization assertions can still contain the raw strings; search those separately when changing a contract.
