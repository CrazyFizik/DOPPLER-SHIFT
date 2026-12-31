import { radarHeard } from '../game/bridgeWarnings';
import { EquipmentLabels } from '../game/EquipmentLabels';
import { loadoutMass_t, type ShipBlueprint } from '../sim/blueprints';
import { TorpedoCatalogue } from '../sim/weapons/catalog/TorpedoCatalogue';
import { eSensorUnitKey } from '../sim/sensors/enums';
import { SensorTuning } from '../sim/sensors/SensorTuning';
import { SensorSuite } from '../sim/sensors/catalog/SensorSuite';
import { EsmReceiver } from '../sim/sensors/units/EsmReceiver';
import { Irst } from '../sim/sensors/units/Irst';
import { RadiansPerDegree } from '../sim/sensors/signals/Signature';
import { ePropulsionCycle } from '../sim/ship/enums';
import { HULL_SECTIONS } from '../sim/ship/subsystem';
import { unitsInSection } from '../sim/ship/units';
import { airDrain, leakRate } from '../sim/ship/damage';
import type { SubSystem } from '../sim/ship/subsystem';
import type { SpaceShip } from '../sim/ship/spaceShip';
import type { ShipView } from '../sim/ship/view';

/** Paired readouts in the selected fitting panel. The search set fills all eight rows. */
export type EquipmentReading = readonly [label: string, value: string | number];
export const EQUIPMENT_ROWS = 8;
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const percent = (fraction: number) => `${Math.round(100 * fraction)}%`;
const onOff = (on: boolean) => on ? 'ON' : 'OFF';
const km = (distance: number) => `${number.format(distance)} KM`;

const cycleNames: Record<ePropulsionCycle, string> = {
    [ePropulsionCycle.NuclearSolid]: 'SOLID CORE',
    [ePropulsionCycle.NuclearLiquid]: 'LIQUID CORE',
    [ePropulsionCycle.NuclearVapor]: 'VAPOR CORE',
    [ePropulsionCycle.NuclearOpen]: 'OPEN CYCLE',
    [ePropulsionCycle.NuclearClosed]: 'CLOSED CYCLE',
    [ePropulsionCycle.NuclearSaltWater]: 'SALT WATER',
    [ePropulsionCycle.Fusion]: 'FUSION',
};

/** Short names for the metered propellant pool, with SI symbols left intact. */
function propellant(ship: ShipBlueprint): string
{
    switch (ship.thruster.engine.cycle)
    {
        case ePropulsionCycle.NuclearSaltWater: return 'BRINE + WATER';
        case ePropulsionCycle.Fusion: return 'H₂ + D + ³He';
        default: return 'LH₂';
    }
}

/** Ratings come from this fitting. Live readings come from the same ship as the schematic. */
export function equipmentReadings(unit: SubSystem, owner: SpaceShip, view: ShipView, docked = false): EquipmentReading[]
{
    const { units, blueprint: ship } = owner;
    const { flight, avionics } = units;
    const { radar, weapons } = view;
    const id = unit.spec.installationId;
    switch (id)
    {
        case 'mainEngine':
        {
            const drive = flight.mainEngine.spec;
            return [
                ['THR', `${number.format(drive.thrust_kN)} KN`], ['THROTTLE', percent(view.throttle)],
                ['VE', `${drive.exhaustVelocity_kms} KM/S`], ['JET', `${number.format(drive.thrust_kN * drive.exhaustVelocity_kms / 2000)} GW`],
                ['CYCLE', cycleNames[ship.thruster.engine.cycle]], ['PROP', propellant(ship)],
                ['FEED', flight.tank.effectiveness() > 0 ? 'CONNECTED' : 'ISOLATED'],
            ];
        }
        case 'rcs':
        {
            const jets = ship.thruster.rcs;
            return [
                ['THR', `${number.format(flight.rcs.spec.translationThrust_kN)} KN`], ['VE', `${jets.exhaustVelocity_kms} KM/S`],
                ['ROT ACC', `${flight.rcs.spec.angularAccel_degs2} °/S²`], ['ROT MAX', `${jets.maxTurnRate_degs} °/S`],
            ];
        }
        case 'tank':
        {
            const capacity = flight.tank.spec.capacity_t;
            const leak_tph = leakRate(owner) * 3600;
            return [
                ['CAP', `${number.format(capacity)} T`], ['ABOARD', `${number.format(view.own.propellant)} T`],
                ['PROP', propellant(ship)], ['FILL', capacity > 0 ? percent(view.own.propellant / capacity) : 'EMPTY'],
                ['LENGTH', `${ship.massGeometry.tankLength_m} M`], ['RADIUS', `${ship.massGeometry.tankRadius_m} M`],
                ['FEED', unit.effectiveness() > 0 ? 'CONNECTED' : 'ISOLATED'],
                ['SUPPLIES', `${EquipmentLabels.mainEngine.Code} + ${EquipmentLabels.rcs.Code}`],
                ['LEAK', `${number.format(leak_tph)} T/H`],
                ['SUPPLY', docked ? 'BASE' : 'ONBOARD'],
            ];
        }
        case 'computer':
            return [
                ['NAV', percent(view.navigationEffectiveness)],
                ['ORDERS', view.navigationEffectiveness === 0 ? 'COAST' : 'FULL'],
                [EquipmentLabels.mainEngine.Code, percent(owner.helm.mainEffectiveness)],
                [EquipmentLabels.rcs.Code, percent(owner.helm.rcsEffectiveness)],
            ];
        case 'powerPlant':
            return [
                ['RATED', `${units.energy.powerPlant.spec.electric_MW} MW`],
                ...HULL_SECTIONS.map((section): EquipmentReading =>
                {
                    const consumers = unitsInSection(units, section).filter(item => item !== unit && item !== units.hull.structure);
                    return [`${section.toUpperCase()} PWR`, `${consumers.filter(item => item.powered).length} / ${consumers.length}`];
                }),
            ];
        case 'habitat':
        {
            const trend = airDrain(owner);
            return [
                ['CAP', units.crew.habitat.spec.crew], ['LIFE SUPP', percent(unit.effectiveness())],
                ['AIR', percent(owner.air)], ['TREND', trend > 0 ? 'FALLING' : trend < 0 && owner.air < 1 ? 'REFILLING' : 'STABLE'],
            ];
        }
        case 'comms':
        {
            const terminal = avionics.comms;
            const model = terminal.Model;
            return [
                ['PPLI', terminal.CanLink ? 'AVAILABLE' : 'OFFLINE'], ['REPORTS', terminal.Heard.size],
                ['NET', terminal.Net?.toUpperCase() ?? 'UNTUNED'], ['CHANNEL', terminal.Net === null ? '—' : `${terminal.Band_GHz} GHZ`],
                ['RATED', `${model.burstPower_kW} KW`], ['BURST', `${model.burst_ms} MS`],
                ['INTERVAL', `${model.minInterval_s} S`], ['MSG', `${model.message_bits} BIT`],
                ['GAIN', `${model.gain_dBi} DBI`], ['TEMP', `${model.noiseTemperature_K} K`],
                ['Eb/N₀', `${model.ebN0_dB} DB`], ['MARGIN', `${model.margin_dB} DB`],
                ['LEAK', `${model.leak_W} W`], ['TX', `${terminal.Transmitter.burstPower_kW} KW`],
            ];
        }
        case eSensorUnitKey.Cms:
        {
            const set = avionics.radar.Set;
            return [
                ['SLOTS', avionics.cms.spec.set.contactCapacity ?? '—'], ['USED', avionics.cms.Picture.OccupiedSlots],
                ['FUSION', onOff(view.cmsAvailable)], ['LOCK', view.lock ?? 'NONE'],
                ['ID RATE', percent(avionics.cms.IdentificationRate)], ['ID SHOW', percent(SensorTuning.classifier.show)],
                ['ID FIRM', percent(SensorTuning.classifier.firm)],
                [`${EquipmentLabels.radar.Code} PROF`, set.profileRange_km > 0 ? km(set.profileRange_km) : '—'],
                [`${EquipmentLabels.fireControl.Code} PROF`, set.fireControl.profileRange_km > 0 ? km(set.fireControl.profileRange_km) : '—'],
            ];
        }
        case eSensorUnitKey.Esm:
        {
            const set = SensorTuning.esm;
            const model = avionics.esm.spec.set;
            return [
                ['SENS', model.sensitivity_dBm === undefined ? '—' : `${model.sensitivity_dBm} DBM`], ['SAMPLE', `${set.update_s} S`],
                ['DF', model.dfAntennas === undefined ? '—' : `${model.dfAntennas} ANT`], ['FLOOR', `${model.bearingFloor_deg ?? '—'}°`],
                ['BRG σ₁', model.dfAntennas === undefined ? '—' : `${(EsmReceiver.Cell(SensorSuite.DirectionFinder(model)).Bearing_rad / RadiansPerDegree).toFixed(1)}°`],
                ['RWR', !view.esmAvailable ? '—' : radarHeard(view) ? 'HEARD' : 'NONE'],
            ];
        }
        case eSensorUnitKey.Irst:
        {
            const set = SensorTuning.ir;
            const band = avionics.irst.spec.set.band_um;
            return [
                ['BAND', band ? `${band[0]}–${band[1]} µm` : '—'],
                ['SAMPLE', `${set.update_s} S`], ['INT', `${set.integration_s} S`],
                ['CELL', `${set.resolution_deg}°`], ['FLOOR', `${(Irst.BearingSigma_rad(Infinity) / RadiansPerDegree).toFixed(2)}°`],
                ['BRG σ₅', `${(Irst.BearingSigma_rad(set.detectionSnr) / RadiansPerDegree).toFixed(2)}°`],
                ['SMOOTH', `${set.smoothing_s} S`],
                ['REF RNG', km(set.rangeRef_km)], ['REF JET', `${number.format(set.referenceJetPower_MW / 1000)} GW`],
            ];
        }
        case eSensorUnitKey.Pcl:
        {
            const set = avionics.pcl.spec.set.directReceiver;
            if (!set) return [['DIRECT', 'UNAVAILABLE']];
            return [
                ['SENS', `${set.sensitivity_dBm} DBM`], ['DIR RNG', km(set.maxRange_km)],
                ['DF', `${set.dfAntennas} ANT`], ['FLOOR', `${set.bearingFloor_deg}°`],
                ['BRG σ₁', `${(EsmReceiver.Cell(set).Bearing_rad / RadiansPerDegree).toFixed(1)}°`],
                ['GAIN', `${set.gain_dBi} DBI`], ['ARRAY', `${SensorTuning.passive.arrayWidth_m} M`],
            ];
        }
        case 'radar':
        {
            const set = avionics.radar.Set;
            return [
                ['SEARCH', !view.cmsAvailable && radar.on ? 'TX ONLY' : onOff(radar.on)], ['FRAME', `${number.format(radar.frame_s)} S`],
                ['RNG', km(radar.range_km)], ['MAX', km(set.maxRange_km)],
                ['PEAK', `${number.format(set.peakPower_kW)} KW`], ['AVG', `${number.format(set.averagePower_kW)} KW`],
                ['DRAW', `${set.emission.draw_MW.toFixed(2)} MW`],
                ['BAND', `${set.emission.band_GHz} GHZ`], ['AREA', `${set.aperture_m2} M²`],
                ['PULSE', `${set.emission.pulse_us} µs / ${set.emission.prf_kHz} KHZ`],
                ['BEAM', `${set.beamWidth_deg.toFixed(2)}°`], ['RES', km(set.rangeResolution_km)],
                ['RNG σ', km(set.accuracy_km)], ['BRG σ', `${set.bearingAccuracy_deg}°`],
                ['PROC', set.processing.toUpperCase()], ['MTI', onOff(radar.mti)],
            ];
        }
        case 'fireControl':
        {
            const set = avionics.radar.Set.fireControl;
            return [
                ['RADAR', !view.cmsAvailable && radar.fireControlOn ? view.radar.fireControlMode ?? 'STBY' : onOff(radar.fireControlOn)], ['RNG', km(avionics.fireControl.spec.range_km)],
                ['PEAK', `${number.format(set.peakPower_kW)} KW`], ['AVG', `${number.format(set.averagePower_kW)} KW`],
                ['DRAW', `${set.emission.draw_MW.toFixed(2)} MW`],
                ['BAND', `${set.emission.band_GHz} GHZ`], ['AREA', `${set.aperture_m2} M²`],
                ['DWELL', `${set.dwell_s} / ${set.lockInterval_s} S`],
                ['BEAM', `${set.beamWidth_deg.toFixed(2)}°`], ['RES', km(set.rangeResolution_km)],
                ['RNG σ', km(set.accuracy_km)], ['BRG σ', `${set.bearingAccuracy_deg}°`],
                ['TEMP', `${set.noiseTemperature_K} K`], ['LOSS', `${set.losses_dB} DB`],
                ['CMS', onOff(view.cmsAvailable)], ['LOCK', view.lock ?? 'NONE'],
            ];
        }
        case 'ew':
        {
            const set = avionics.ew.spec.set;
            const transmitter = (on: boolean) => view.ew.available ? onOff(on) : 'OFFLINE';
            return [
                ['JAM', transmitter(view.ew.jammer)], ['DRFM', transmitter(view.ew.drfmActive)],
                ['RATED', `${set.jammer.power_kW} KW`], ['GAIN', `${set.jammer.gain_dBi} DBI`],
                ['BAND', `${set.emission.band_GHz} GHZ`], ['BW', `${set.jammer.bandwidth_MHz} MHZ`],
                ['GHOSTS', set.drfmGhosts],
                ['DURATION', `${set.drfmActive_s} S`], ['RECHARGE', `${set.drfmReload_s} S`],
                ['EFF', `${Math.round(set.transmitterEfficiency * 100)}%`], ['HOTEL', `${set.hotel_kW} KW`],
                ['DRAW', `${set.emission.draw_MW.toFixed(3)} MW`], ['READY IN', `${Math.ceil(view.ew.drfmReadyIn)} S`],
            ];
        }
        case 'cmee':
        {
            const { cmee } = view;
            const set = owner.blueprint.cmee;
            return [
                ['PACKS', `${cmee.packs} / ${set.packs}`], ['STATE', !cmee.available ? 'OFFLINE' : cmee.busy ? 'BUSY' : cmee.packs ? 'READY' : 'EMPTY'],
                ['PER PACK', set.charges], ['PER SIDE', set.charges / 2],
                ['CHAFF LIFE', `${set.chaffLife_s} S`], ['FLARE LIFE', `${set.flareLife_s} S`],
                ['RCS', `${number.format(set.rcs_m2)} M²`], ['EJECT', `${number.format(set.eject_kms * unit.effectiveness() * 1000)} M/S`],
                ['INTERVAL', `${set.interval_s} S`], ['READY IN', `${Math.ceil(cmee.readyIn_s)} S`],
            ];
        }
        case 'bay':
        {
            const loaded = weapons.tubeLoads.filter(item => item !== null).length;
            const loadout = { ...weapons.stores };
            for (const type of weapons.tubeLoads) if (type !== null) loadout[type]++;
            return [
                ['TUBES', weapons.tubes], ['READY', weapons.tubesReady],
                ['LOADED', loaded], ['STOWED', weapons.magazine - loaded],
                ...weapons.families.map((type): EquipmentReading => [
                    ship.tubeSize ? TorpedoCatalogue.Get(type, ship.tubeSize).code : type.toUpperCase(), loadout[type],
                ]),
                ['TOTAL', weapons.magazine], ['FREIGHT', `${number.format(ship.payload.cargo_t)} T`],
                ['SIZE', ship.tubeSize ? TorpedoCatalogue.Size(ship.tubeSize).code : '—'],
                ['STOCK', `${number.format(loadoutMass_t({ loadout, tubeSize: ship.tubeSize }))} T`],
            ];
        }
        case 'pds':
        {
            const set = units.weapons.pds.spec.set;
            const pds = weapons.pds;
            return [
                ['MOUNTS', pds.mounts], ['READY', pds.ready],
                ['RNG', km(set.range_km)], ['SPREAD', `${set.patternSpread_deg}°`],
                ['RELOAD', `${set.reload_s} S`], ['PER MT', `${set.magazine_s} S`],
                ['RELOADING', pds.reloading], ['LOADED', `${number.format(pds.loaded_s)} S`],
                ['RESERVE', `${number.format(pds.reserve_s)} S`],
            ];
        }
        case 'structure':
            return [['RATED', units.hull.structure.spec.maxIntegrity]];
    }
}
