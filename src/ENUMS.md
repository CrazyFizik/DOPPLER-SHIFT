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
| [sim/weapons/enums.ts](sim/weapons/enums.ts) | Launch permissions, receiver modes, guidance and disarm reasons. |
| [sim/ai/enums.ts](sim/ai/enums.ts) | Fleet-command group assignments. |
| [sim/enums.ts](sim/enums.ts) | Simulation-wide RNG stream purposes. |
| [game/enums.ts](game/enums.ts) | Sector missions, support services, duel results and bridge reports. |
| [ui/enums.ts](ui/enums.ts) | Stations of the bridge and the colours of its keys. |
| [audio/enums.ts](audio/enums.ts) | Groups of sounds that the player can switch off. |
| [game/ceres/enums.ts](game/ceres/enums.ts) | Ceres chart keys, assignments and fleet traffic. |

## Using and changing enums

- Import a value from its owning module, for example `import { eSide, eShipType } from './sim/ship/enums'`. Use `eSide.Blue` in code; its serialized value remains `"blue"`.
- Use `import type` only when a symbol appears exclusively in a type annotation. An enum used in an initializer, comparison or computed key needs a runtime import.
- Give every member an explicit stable value. Changing a serialized string also affects JSON data, CSS attributes, UI controls, reports or saved research fixtures that use it.
- Use enum members in domain comparisons and enum-keyed tables: `{ [eStandardIdentity.Friend]: value } satisfies Record<eStandardIdentity, Value>`. Exhaustive tables should cover the entire enum without a type assertion.
- At text/JSON boundaries, validate before accepting a value. `checkOneOf` in [data.ts](sim/data.ts) accepts `Object.values(eShipType)`; Flight Lab finds a selected value in the allowed enum/list. `value as eSomeEnum` is not validation.
- Keep an explicit ordered list when order is observable: `HULL_SECTIONS`, `PILOT_KINDS`, `INTEGRATION_METHODS`, `COMBAT_SLOTS` and encounter RNG purposes. Reordering RNG purposes changes seeded encounters; reordering a selector can change its numbered shortcuts.
- The design-study enums are numeric. TypeScript adds reverse name mappings to numeric enums, so do not treat their unfiltered `Object.values()` as a list of numeric choices. The gameplay string enums have no reverse mapping.
- When adding an enum, document the domain and any non-obvious members, add it to this index, and inspect runtime import dependencies. Sensor enums live in [sensors/enums.ts](sim/sensors/enums.ts), while [Observation.ts](sim/sensors/Observation.ts) carries the bearing payload. Both avoid runtime dependencies on the pipelines.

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
| [eShipType](sim/ship/enums.ts) | Exact registered hull class and ship-data key: `patrolCraft`, `patrolBoat`, `torpedoBoat`, `fastAttackCraft`, `patrolShip`, `corvette`, `frigate`, `destroyer`, `heavyCruiser`, `lightCruiser`, `battleship`, `battlecruiser`, `carrier`, `auxiliary`, `merchant`. `Merchant` is civilian cargo traffic. |
| [eShipTypeCode](sim/ship/enums.ts) | Exact ship designation in IFF: `PC`, `PB`, `PT`, `FAC`, `PG`, `FS`, `FF`, `DD`, `CA`, `CL`, `BB`, `BC`, `CV`, `AA`, `MS`. `MS` identifies a merchant ship. In particular FS is a corvette and FF is a frigate. CC is not an exact designation: it is the generic symbol for any cruiser and names the `cruiser` slot. |
| [ePennantFamily](sim/ship/enums.ts) | Numbering families `P`, `F`, `D`, `C`, `R`, `A`, `M` (merchant). Several exact ship types share a family; a pennant is the family letter plus the assigned number. |
| [eShipRank](sim/ship/enums.ts) | Registered mass rank, serialized as `I`, `II`, `III`, `IV`. `rankOf` defines the thresholds; rank I is the largest band. |
| [eService](sim/ship/enums.ts) | `Independent` → `independent` allows solo and group duty. `Formation` → `formation` requires company when [Fleet Command forms a group](sim/ai/fleetCommand.ts#L103). |
| [eHullType](sim/ship/enums.ts) | `Starship` → `starship`, `Starcruiser` → `starcruiser`: the scale used for name selection. |
| [eFaction](sim/ship/enums.ts) | A faction of the setting, keyed by its concept name: `Independent` → `independent` (the default, first so that it takes 0 in the C# port), `SolarEmpire` → `solarEmpire`, `MartianRepublic` → `martianRepublic`, `TradeUnion` → `tradeUnion`, `VenusTechnate` → `venusTechnate`, `SpacePirates` → `spacePirates`. The game shows each faction's official name from `data/factions.json`. `FACTION_PARTY` maps the five to their parties one to one; `FLEET_FACTIONS` lists the two that commission warships from a project roster; `SIDE_FACTION` casts the encounter sides. |
| [eParty](sim/ship/enums.ts) | A party of the setting, named by its colour: `BlueParty` → `blueParty` (aristocrats), `RedParty` → `redParty` (the military), `GreenParty` → `greenParty` (traders), `WhiteParty` → `whiteParty` (scientists), `BlackParty` → `blackParty` (against all, unofficial). |
| [eCorporation](sim/ship/enums.ts) | A corporation of the setting, keyed by its concept name: `VestalTrust`, `SolidusBank`, `AgerPublicus`, `MartianCorporation`, `SeleneGroup`, `TradeUnion`, `JohnCompany`, `RingLeague`, `LomonosovInstitute`, `MaxwellLabs`, `MuranoOptics`, `ResearchCommittee`, `SpacePirates`, each serialized in camelCase. Official names, prefixes and the faction each serves come from `data/corporations.json`; `MAJOR_CORPORATION` names each faction's major. Not yet in a scenario. |
| [eCombatSlot](sim/ship/enums.ts) | Sector formation role: `smallCraft`, `corvette`, `frigate`, `destroyer`, `cruiser`, `capital`. A slot can accept several exact `eShipType` values. `cruiser` accepts `lightCruiser` and `heavyCruiser`. |
| [eSide](sim/ship/enums.ts) | Encounter side: `Blue` → `blue` (the player's side, the Martian Republic at Ceres), `Red` → `red` (the Solar Empire at Ceres), `Neutral` → `neutral` (traders, the TradeUnion at Ceres). |
| [eShipyard](sim/ship/enums.ts) | Construction licence in a blueprint. `martianRepublic` permits Martian hulls only, `solarEmpire` permits Earth hulls only, and `public` places no restriction on the operator. |
| [eStation](sim/ship/enums.ts) | Equipment's functional station: `CMD`, `HELM`, `SENS`, `WEAP`, `ENG`. These codes do not assign named crew or physical watches. |
| [eSection](sim/ship/enums.ts) | Shadow-shield hull zones in `HULL_SECTIONS` order: `Bow` → `bow`, `Midships` → `mid`, `Stern` → `stern`. |
| [eHitSide](sim/ship/enums.ts) | The quadrant a burst came from, logged as `HIT BOW / PORT / STARBOARD / STERN`: `bow`, `port`, `starboard`, `stern`. Both beams strike `mid`. |
| [eShipLoss](sim/ship/enums.ts) | How a ship was lost: `reactor` (prompt explosion), `stern` (abandoned, reactor countdown), `split` (bow piece drifts, stern piece countdown), `bow` (crew killed, dark hulk), `derelict` (air ran out). |
| [eCrewStatus](sim/ship/enums.ts) | Crew outcome independent of hull aftermath: `aboard`, `evacuating` (5–15 game minutes after a survivable loss), `evacuated`, `dead` (immediate bow/reactor loss). A terminal own-crew outcome ends the sector run. |
| [eTubeSize](sim/ship/enums.ts) | Layout units per position. None = 0, Standard = 1 (S1), Medium = 2 (S2), Heavy = 4 (S3). The [size catalogue](../data/torpedoSizes.json) supplies linear scales 1, 1.5 and 2 and masses 500, 1,700 and 4,000 kg. SARH, DUAL, ARM and CMD support all three. The active fleet uses S1 and S2. |
| [eUnitStatus](sim/ship/enums.ts) | Local condition. `normal`, `damaged` (repaired by the crew, worn until a yard restores it), `failure` (under repair), `offline` (disabled or absent), `destroyed` (terminal or externally imposed). A switch and lack of supply preserve the work left and the wear. |
| [eRepairDifficulty](sim/ship/enums.ts) | Duration factor for every new work increment. `easy` ×0.5, `normal` ×1 and `hard` ×2. |
| [ePowerState](sim/ship/enums.ts) | Ship power summary: `on`, `scram` (drive reactor shut down), `down` (power plant unavailable). SCRAM takes display priority. |
| [ePropulsionCycle](sim/ship/enums.ts) | Fitted drive technology: `nuclear-solid`, `nuclear-liquid`, `nuclear-vapor`, `nuclear-open`, `nuclear-closed`, `nuclear-salt-water`, `fusion`. It describes hardware; observed IR evidence remains noisy and separate. |
| [eDriveCode](sim/ship/enums.ts) | Drive class of a fitted engine, in the Atomic Rockets Drive Table coding, values verbatim: `CHEM`, `CHEM LIQ`, `CHEM SOLID`, `ESTAT`, `EMAG`, `ETHERM`, `BEAM`, `NTR SOLID`, `NTR LIQUID`, `NTR VAPOR`, `NTR GAS CL`, `NTR GAS OP`, `NTR FRAG`, `FUSION`, `PULSE`, `AM SOLID`, `AM PLASMA`, `AM BEAM`, `OTHER`. Salt water is `NTR GAS OP`; pulsed fusion is `PULSE`. |
| [eSizeTag](sim/ship/enums.ts) | Name-catalogue size buckets: `SmallStarShip`, `MediumStarShip`, `LargeStarShip`, `LightStarCruiser`, `HeavyStarCruiser`. `NameGroup` remains a type alias for this enum. |
| [eNameStyle](sim/ship/enums.ts) | `transliterated` or `english`: which spelling set to use. |

## Sensors and contact picture

| Enum and definition | Meaning and stable values |
|---|---|
| [eObjectKind](sim/sensors/enums.ts) | A private simulation kind. Values are `ship`, `asteroid`, `ejecta` (a temporary particle cloud), `beacon`, `jammerBuoy`, `chaff`, `flare`, `torpedo` and `debris`. Only observed evidence can supply a contact label. |
| [eBroadcastRole](sim/sensors/enums.ts) | `NAV` marks a transmitter listed on the public chart and `SHIP` marks a ship declaration. Neither role assigns a side. |
| [eSpectralClass](sim/sensors/enums.ts) | IR source family: `ntr`, `fusion`, `chemical`, `flare`, `radiator`. Nuclear and fusion exhaust both support the broader ship hypothesis; these are game spectral families. |
| [eSpectralGroup](sim/sensors/enums.ts) | Aggregated IR evidence: `ship`, `motor`, `flare`. A ship can show either its nuclear plume or its radiators. |
| [eIdentityFeature](sim/sensors/enums.ts) | Indices for size, radiator and plume light, transmitter models and a close profile. `Line` starts two equipment blocks of `ChannelPlan.Channels` entries each, presence followed by level. |
| [eEmitterKind](sim/sensors/enums.ts) | Radio emitter: `radar`, `fc`, `jammer`, `iff`, `xpdr`, `seeker`, `equipment`. `fc` means fire control; `xpdr` means transponder. Equipment leakage is a set of measured frequency lines, without an exposed model or hull ID. |
| [eRangeSensor](sim/sensors/enums.ts) | Ranged measurement provenance: `radar` (our active radar) or `passive` (bistatic radar). |
| [eRangeDoppler](sim/sensors/enums.ts) | `corrected`, `uncorrected`, `none`: whether a search radar's plot extractor removes its chirp's range–Doppler shift with the measured RV (radars.json `rangeDoppler`). Corrected leaves the coupling times the RV error; uncorrected keeps the coupling times the RV left by its Doppler filter as a bias; none is an unmodulated pulse without coupling. |
| [eRadarProcessing](sim/sensors/enums.ts) | `doppler`, `incoherent`: a search radar's echo processing (radars.json `processing`). Doppler is a coherent filter bank over ±`dopplerCoverage_kms`: it measures RV and runs MTI. Incoherent is one wide filter over the same window, paid for in noise: no RV, no MTI. |
| [eSearchPattern](sim/sensors/enums.ts) | The `searchPattern` field in radars.json selects a repeating scale (`single`), alternating scope paint (`staggered`) or corroboration across visits (`majority`). |
| [eSearchStage](sim/sensors/enums.ts) | Per-contact NSR contribution. `SRC` maps to TEN, `RWS` to ACQ and `TWS` to TRK. Absent for a passive or FCR-only solution. |
| [eFireControlMode](sim/sensors/enums.ts) | `OFF`, `STBY`, `TRACK`, `ILLUM` and `FIXED` cover off, standby, single-target tracking, illumination for an in-flight round and an unsteered live beam during a CMS outage. Derived from equipment, the held track and fitted guidance priority. |
| [eBearingSensor](sim/sensors/enums.ts) | Bearing measurement provenance: `esm` or `ir`. |
| [eTrackSource](sim/sensors/enums.ts) | Bridge source lamps: `R` active radar, `P` passive radar, `E` ESM, `I` infrared. |
| [eMeasurement](sim/sensors/enums.ts) | Flags on an observation for measured bearing, range, radial speed, a bistatic projection and spectral evidence. A miss has no components. |
| [eMotionNoiseModel](sim/sensors/enums.ts) | Single-knob (`1 g`) step-invariant manoeuvre uncertainty law: `dwnaRenewal` (default Schmidt-Kalman consider acceleration renewed along observed axes), `persistent` (consider acceleration without renewal) and `cwnaRevisit` (per-axis revisit-scaled CWNA with consider fallback in silence). |
| [eTrackQualityModel](sim/sensors/enums.ts) | Observer-local spatial quality mapping onto `[0, 1]`: `logHypot` (default Link 16-style logarithmic RMS radius), `areaEntropy` (rotation-invariant 2D ellipse differential entropy with logarithmic bearing floor) and `linearHypot` (linear RMS baseline). |
| [eObservationChannel](sim/sensors/enums.ts) | Independent receiver histories for `search`, `fireControl`, `passive`, `esm` and `infrared`. Both active sets contribute to the same `R` lamp. |
| [eCommsNet](sim/comms/enums.ts) | A block of the communications band plan (`data/comms.json`): `martianRepublic`, `civil`, `solarEmpire`. A side reports on its own block; the distress channel is shared. |
| [eFleetReport](sim/comms/enums.ts) | Terminal report kinds include main engine changes (`maneuver`), fire-control locks (`illuminate`), torpedo launches (`launch`) and equipment changes (`status`). The SOS beacon sends `distress` on the shared channel. |
| [eSensorUnitKey](sim/sensors/enums.ts) | Installed sensor/processing unit: `cms`, `esm`, `irst`, `pcl`. The search and fire-control radars are separate installations. |
| [eContactActivation](sim/sensors/enums.ts) | `run` uses the accumulated chance of consecutive detections. `medianLook` admits a single look at Pd ≥ 0.5. Neither sets a track lifetime. |
| [eContactHold](sim/sensors/enums.ts) | Strongest live support in order of precedence. Range wins over a bearing. None permits a remembered contact to coast. Separate from the smoothed mode. |
| [eTrackStatus](sim/sensors/enums.ts) | Public lifecycle status. `tentative` remains private in Contact Tracking until admission. `confirmed`, `coasting` and `lost` can appear on the bridge. |
| [eTrackMode](sim/sensors/enums.ts) | What supports the estimate: `TEN`, `ACQ`, `TRK`, `BRG`, `PSV`, `DR`, `DATUM`, `LOST`. Mode is derived from measurements and uncertainty, separately from lifecycle status. |
| [eStandardIdentity](sim/sensors/enums.ts) | The single CMS operator assessment. PENDING and UNKNOWN read UNKNOWN. ASSUMED FRIEND and FRIEND read FRIENDLY? and FRIENDLY. NEUTRAL requires firm evidence. SUSPECT and HOSTILE read ENEMY? and ENEMY. An attributed attack temporarily gives all but FRIEND and HOSTILE the IFF label HOSTILE and enemy priority. Operator evidence remains independent. |
| [eContactCall](sim/sensors/enums.ts) | Contact-picture call-outs: `new`, `classified`, `identified`, `lost`, `recovered` (same history). |
| [eAssessment](sim/sensors/enums.ts) | Battle-damage evidence: `HIT` observed impact, `MIA` missing after a hit, `KIA` confirmed destruction. |
| [eDefenceReason](sim/sensors/enums.ts) | INBOUND authorises a threat for automatic defence. NO RANGE, STALE, UNCLASSIFIED, NON-WEAPON, NO CLOSURE and FRIENDLY explain withheld fire. |
| [eClosureSource](sim/sensors/enums.ts) | DOPPLER uses a current radial measurement. RANGE TREND uses two measured distances with a drop larger than their combined uncertainty. |
| [eCategory](sim/sensors/enums.ts) | The classifier can report `VESSEL`, `ORDNANCE`, `DECOY`, `ROCK` or `DEBRIS`. [Chart entries](sim/sensors/picture/ChartedIdentity.ts) explicitly declare `NAV BEACON` or `EW BUOY`. These entries have no T-number. A station supplies its public affiliation. A buoy with no declared owner has unknown affiliation. |

## Weapons, encounters and missions

| Enum and definition | Meaning and stable values |
|---|---|
| [eLaunchLock](sim/weapons/enums.ts) | A prospective STT can justify a plan. Only held STT can authorize a semi-active release. |
| [eLaunchReason](sim/weapons/enums.ts) | `ready` permits release. The first missing requirement maps to NO TRK (assignment), NO CMS (ship computer), NO RNG (position) or NO LCK (held lock, NO ACQ once fire control has given up). |
| [eGuidanceMode](sim/weapons/enums.ts) | `semiActive`, `active`, `antiRadiation`, `infrared` and `command` identify the current channel for guidance, AI and bridge displays. ARM, SARH and DUAL receive one launch bearing. After release they measure signals locally. SARH and DUAL receive reflected illumination. Only DUAL carries an active radar. Only CMD accepts ship updates. Its LP computer requires a position at release, including DR or DATUM. Only a confirmed point on the assigned track can update it. |
| [eGuidanceLaw](sim/weapons/enums.ts) | `pursuit` (PP), `leadPursuit` (LP, CMD), `pureProportional` (PPN, ARM), `trueProportional` (TPN, SARH and DUAL) and `augmented` (APN). [GuidanceFactory](sim/weapons/guidance/GuidanceFactory.ts) installs one instance per computer. A receiver change preserves it. |
| [eRoundFormat](sim/weapons/enums.ts) | Saved round and magazine keys. Format 1 maps the combined `sarh` to `dual`. Format 2 keeps both families distinct. An unversioned `sarh` is ambiguous. |
| [eNavigationPhase](sim/weapons/enums.ts) | `initial` awaits clearance, `midcourse` follows the cue or track and `terminal` latches at a local close indication or a supported final CMD approach. Loss of support and an empty tank preserve it. |
| [eThrustPhase](sim/weapons/enums.ts) | `boost` recovers cruise, `coast` leaves only steering and `sprint` spends the remaining budget after commitment, with steering first. The motor records the last forward task alongside delivered throttle. A correction alone uses `coast` and can still burn. |
| [ePastEstimate](sim/weapons/enums.ts) | After passing a supported CMD estimate, `seek` continues steering toward it and `coast` withholds thrust. |
| [eWeaponSignal](sim/weapons/enums.ts) | The onset of paid defensive fire or a located flash. The observer learns only its own roles. |
| [eTorpedoComponent](sim/weapons/enums.ts) | Each round has a motor, tank, computer, battery, fuse, warhead and either a seeker or a command receiver. A failed installation stays failed for the rest of the flight. |
| [eRoundEnd](sim/weapons/enums.ts) | A burst, miss, expiry or interception consumes the flight once. |
| [eFixSource](sim/weapons/enums.ts) | The last estimate came from a launch cue, a CMD update or a local seeker. |
| [eGuidanceState](sim/weapons/enums.ts) | `search` starts with a cue, `track` holds observations and `memory` follows loss. Only the computer uses `waiting` when a command point is unavailable or spent. ARM and DUAL search their fixed sector after an empty first look or a loss. SARH keeps its last narrow field. |
| [eDisarmReason](sim/weapons/enums.ts) | `fuel` for the post-burn timeout and `lifetime` for the deadline from launch. |
| [eStreamPurpose](sim/enums.ts) | The seeded streams are `radar`, `fireControl`, `passive`, `esm`, `ir`, `tracker`, `ai`, `ew`, `weapons`, `damage`, `faults`, `fuse`, `events`, `crew`, `ghost`, `display`, `identification`, and `cmee`. [Stream IDs](sim/encounter/streams.ts) preserve replay independently of declaration order. Assign a new slot for each new purpose. |
| [eGroupRole](sim/ai/enums.ts) | Fleet AI assignment: `hunter`, `patrol` (holds a post: its route's circle), `convoy`. |
| [eFireControlDecision](sim/ai/enums.ts) | Captain's weighted choices: `idle` (no FC task), `track` (a selected contact), `dark` (FC, SEARCH and jammer off). Separate from the physical FC mode and from seeker priority. |
| [eGroupTemplate](sim/ai/enums.ts) | [Formation catalogue](../data/groupTemplates.json) keys. `csg` is a Strike Group led by a battleship or battlecruiser, `tg` a Tactical Group led by a cruiser and `squadron` four warships of one exact type. `mio` selects an entire Escort Group (FF + 2 FS or PG + 2 PB). Scenarios supply the ships in a `transport` (a merchant voyage with any escorts) or `garrison` (a station guard). |
| [eGroupTemplateCode](sim/ai/enums.ts) | Short designations for Strike Group (`SG`), Tactical Group (`TG`), Squadron (`SQ`) and Escort Group (`EG`). Transport and Garrison have no assigned abbreviation. |
| [eDuelStatus](game/enums.ts) | Historical duel result lifecycle: `active`, `resolving`, `victory`, `defeat`, `mutual-loss`, `disarmed`. A duel result does not terminate the surviving sector. |
| [eMissionKind](game/enums.ts) | Task objective: `navigate`, `hunt`, `convoy`, `strike`, `destroy`, `identify`; Fleet Command's net orders `patrol`, `attack`, `recon`, `rtb`. |
| [eBaseKind](game/enums.ts) | A charted base, keyed in [data/sector.json](../data/sector.json): `fleetBase`, `navalBase`, `outpost` (a picket, no trade), `port` (neutral trade). |
| [eCaption](game/enums.ts) | Order in which chart names claim room on NAV: `Selected`, `Task`, `Service`, `Report` (enemies that only other ships hold), `Place`. |
| [eShotWorth](game/enums.ts) | `GOOD`, `FAIR`, `POOR`: the worth of a shot at the selected contact, from the number a captain weighs. |
| [eSoundGroup](audio/enums.ts) | `hits`, `signals`: the two switches of SETTINGS · SOUND. |
| [eBridgeStation](ui/enums.ts) | The five stations. Values are the ids of their panels in the page. |
| [eKeyLamp](ui/enums.ts) | `busy`, `fail`: the colour of a key that is not simply on or off, the `data-lamp` attribute of the style sheet. |
| [eMissionStatus](game/enums.ts) | Task progress includes `open`, `done`, `failed` and `relieved` (replaced without credit). Crew outcomes determine run end. |
| [eCeresPort](game/ceres/enums.ts) | Stable station indices 0–6 identify Khiva, Crown, Merv, Termez, Occator, Dawn and Haulani. |
| [eDuty](game/ceres/enums.ts) | One current assignment per group or private captain. Naval duties are `depart` (outbound gate), `survey`, `patrol`, `ambush` (contest an opposing lane), `guard`, `escort`, `search`, `interdict` and `return`. Commercial duties include `deliver`, `recover`, `escort` and `raid`. |
| [eDispatch](game/ceres/enums.ts) | Addressed fleet or civil message with a stable serial. Values are `order`, `report`, `request`, `reply`, `notice` and `result`. |
| [eCeresRequest](game/ceres/enums.ts) | A captain may request `nearby` (30,000–60,000 km), `retask`, `withdraw`, `support` or `verify` for a waybill. |
| [eServiceKind](game/enums.ts) | Fleet support request: `supply` or `repair`. |
| [eTugPhase](game/enums.ts) | The rescue ship flies `inbound`, works `alongside`, then flies back to its dispatch port (`returning`). |
| [eRadioCall](game/enums.ts) | The player's call up the fleet net (COM REPORTS), as AI captains report: `contact`, `lost`, `complete`, `damage`, `winchester`, `ready`. |
| [eReportLevel](game/enums.ts) | Bridge report urgency: `warning` (a threat now), `caution` (needs attention), `advisory` (routine). Also the log lines' `data-level` CSS attribute. |
| [eReport](game/enums.ts) | Every bridge log and radio line, keyed to its terse text in [data/reports.json](../data/reports.json), for example `spike`, `vampire`, `reactorScram`, `taskComplete`. [reports.ts](game/reports.ts) checks the file and each text's placeholders on load. |

## Numeric design-study classifications

The numeric estimates in [designEnums.ts](sim/ship/designEnums.ts) belong to the hull study. In [designClassification.ts](sim/ship/designClassification.ts), `classifyHullDesign` uses the design volume in m³ and returns study tags. `classifyPatrolHull` checks registered tonnes and `eService` against PB, PG, FS and FF, returning an `eShipType` or `undefined`. The [registry](sim/ship/registry.ts) resolves the exact type declared by the blueprint. Existing numeric codes and gaps are intentional.

| Enum | Meaning |
|---|---|
| `eDesignShipType` | `None=0`, `Starfighter=1`, `Starship=2`, `Starcruiser=4`: design scale. |
| `eOperatingRange` | `BrownWater=0`, `GreenWater=1`, `BlueWater=2`: operating-range capability index. |
| `eDesignRank` | Numeric ranks `I=1` through `IV=4`; distinct from the registry's Roman-numeral strings. |
| `eDesignSize` | Size-rating thresholds from `None=0` to `Heavy=25000`; `estimateSize` in `designClassification.ts` defines their use. |
| `eDesignFlag` | Numeric designation flags; values preserve their power-of-two layout, with `Y=0`. See each member's role. |
| `eDesignHull` | Numeric hull categories with reserved gaps. |
| `eDesignPrefix` | Numeric design/equipment role codes; distinct from IFF's `eShipTypeCode`. |
| `eOperatingLicense` | `Private=0` (every captain and company), `Military=1` (warship equipment, letters of marque, military charters), `Authority=2` (the Senate's licence, the highest). |
| `eDesignRole` | `Patrol=0`, `Escort=1`, `Interceptor=2`, `Destroyer=3`, `Scout=4`, `Support=5`. |

## Finding definitions and callers

From the game directory, `rg -n '^export enum ' src` lists definitions. Search an enum name to find imports and members, for example `rg -n 'eTrackSource' src tests`. Use the IDE's Go to Definition on the enum/member for its owning module and Find All References for typed callers. Serialization assertions can still contain the raw strings; search those separately when changing a contract.
