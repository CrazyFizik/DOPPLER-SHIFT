import { EquipmentLabels } from '../game/EquipmentLabels';
import { loadoutMass_t, type ShipBlueprint } from '../sim/blueprints';
import { TorpedoCatalogue } from '../sim/weapons/TorpedoCatalogue';
import { eSensorUnitKey } from '../sim/sensors/enums';
import { SENSOR_TUNING } from '../sim/sensors/tuning';
import { directionFinderOf } from '../sim/sensors/sensorSuite';
import { esmCell, irBearingSigma_rad } from '../sim/sensors/passive';
import { DEG } from '../sim/sensors/signature';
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
const km = (distance: number) => `${number.format(distance)} km`;

const cycleNames: Record<ePropulsionCycle, string> = {
    [ePropulsionCycle.NuclearSolid]: 'SOLID CORE',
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
                ['THR', `${number.format(drive.thrust_kN)} kN`], ['THROTTLE', percent(view.throttle)],
                ['VE', `${drive.exhaustVelocity_kms} km/s`], ['JET', `${number.format(drive.thrust_kN * drive.exhaustVelocity_kms / 2000)} GW`],
                ['CYCLE', cycleNames[ship.thruster.engine.cycle]], ['PROP', propellant(ship)],
                ['FEED', flight.tank.effectiveness() > 0 ? 'CONNECTED' : 'ISOLATED'],
            ];
        }
        case 'rcs':
        {
            const jets = ship.thruster.rcs;
            return [
                ['THR', `${number.format(flight.rcs.spec.translationThrust_kN)} kN`], ['VE', `${jets.exhaustVelocity_kms} km/s`],
                ['ROT ACC', `${flight.rcs.spec.angularAccel_degs2} °/s²`], ['ROT MAX', `${jets.maxTurnRate_degs} °/s`],
            ];
        }
        case 'tank':
        {
            const capacity = flight.tank.spec.capacity_t;
            const leak_tph = leakRate(owner) * 3600;
            return [
                ['CAP', `${number.format(capacity)} t`], ['ABOARD', `${number.format(view.own.propellant)} t`],
                ['PROP', propellant(ship)], ['FILL', capacity > 0 ? percent(view.own.propellant / capacity) : 'EMPTY'],
                ['LENGTH', `${ship.massGeometry.tankLength_m} m`], ['RADIUS', `${ship.massGeometry.tankRadius_m} m`],
                ['FEED', unit.effectiveness() > 0 ? 'CONNECTED' : 'ISOLATED'],
                ['SUPPLIES', `${EquipmentLabels.mainEngine.Code} + ${EquipmentLabels.rcs.Code}`],
                ['LEAK', `${number.format(leak_tph)} t/h`],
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
                ['NET', terminal.Net?.toUpperCase() ?? 'UNTUNED'], ['CHANNEL', terminal.Net === null ? '—' : `${terminal.Band_GHz} GHz`],
                ['RATED', `${model.burstPower_kW} kW`], ['BURST', `${model.burst_ms} ms`],
                ['INTERVAL', `${model.minInterval_s} s`], ['MSG', `${model.message_bits} bit`],
                ['GAIN', `${model.gain_dBi} dBi`], ['TEMP', `${model.noiseTemperature_K} K`],
                ['Eb/N₀', `${model.ebN0_dB} dB`], ['MARGIN', `${model.margin_dB} dB`],
                ['LEAK', `${model.leak_W} W`], ['TX', `${terminal.Transmitter.burstPower_kW} kW`],
            ];
        }
        case eSensorUnitKey.Cms:
        {
            const set = avionics.radar.Set;
            return [
                ['SLOTS', avionics.cms.spec.set.contactCapacity ?? '—'], ['USED', avionics.cms.Picture.OccupiedSlots],
                ['FUSION', onOff(view.cmsAvailable)], ['LOCK', view.lock ?? 'NONE'],
                ['ID RATE', percent(avionics.cms.IdentificationRate)], ['ID SHOW', percent(SENSOR_TUNING.classifier.show)],
                ['ID FIRM', percent(SENSOR_TUNING.classifier.firm)],
                [`${EquipmentLabels.radar.Code} PROF`, set.profileRange_km > 0 ? km(set.profileRange_km) : '—'],
                [`${EquipmentLabels.fireControl.Code} PROF`, set.fireControl.profileRange_km > 0 ? km(set.fireControl.profileRange_km) : '—'],
            ];
        }
        case eSensorUnitKey.Esm:
        {
            const set = SENSOR_TUNING.esm;
            const model = avionics.esm.spec.set;
            return [
                ['SENS', model.sensitivity_dBm === undefined ? '—' : `${model.sensitivity_dBm} dBm`], ['SAMPLE', `${set.update_s} s`],
                ['DF', model.dfAntennas === undefined ? '—' : `${model.dfAntennas} ANT`], ['FLOOR', `${model.bearingFloor_deg ?? '—'}°`],
                ['BRG σ₁', model.dfAntennas === undefined ? '—' : `${(esmCell(directionFinderOf(model)).Bearing_rad / DEG).toFixed(1)}°`],
                ['RWR', !view.esmAvailable ? '—' : view.rwr.radarSignal ? 'PRESENT' : 'NONE'],
            ];
        }
        case eSensorUnitKey.Irst:
        {
            const set = SENSOR_TUNING.ir;
            const band = avionics.irst.spec.set.band_um;
            return [
                ['BAND', band ? `${band[0]}–${band[1]} µm` : '—'],
                ['SAMPLE', `${set.update_s} s`], ['INT', `${set.integration_s} s`],
                ['CELL', `${set.resolution_deg}°`], ['FLOOR', `${(irBearingSigma_rad(Infinity) / DEG).toFixed(2)}°`],
                ['BRG σ₅', `${(irBearingSigma_rad(set.detectionSnr) / DEG).toFixed(2)}°`],
                ['SMOOTH', `${set.smoothing_s} s`],
                ['REF RNG', km(set.rangeRef_km)], ['REF JET', `${number.format(set.referenceJetPower_MW / 1000)} GW`],
            ];
        }
        case eSensorUnitKey.Pcl:
        {
            const set = avionics.pcl.spec.set.directReceiver;
            if (!set) return [['DIRECT', 'UNAVAILABLE']];
            return [
                ['SENS', `${set.sensitivity_dBm} dBm`], ['DIR RNG', km(set.maxRange_km)],
                ['DF', `${set.dfAntennas} ANT`], ['FLOOR', `${set.bearingFloor_deg}°`],
                ['BRG σ₁', `${(esmCell(set).Bearing_rad / DEG).toFixed(1)}°`],
                ['GAIN', `${set.gain_dBi} dBi`], ['ARRAY', `${SENSOR_TUNING.passive.arrayWidth_m} m`],
            ];
        }
        case 'radar':
        {
            const set = avionics.radar.Set;
            return [
                ['SEARCH', onOff(radar.on)], ['FRAME', `${number.format(radar.frame_s)} s`],
                ['RNG', km(radar.range_km)], ['MAX', km(set.maxRange_km)],
                ['PEAK', `${set.peakPower_kW / 1000} MW`], ['AVG', `${number.format(set.averagePower_kW)} kW`],
                ['DRAW', `${set.emission.draw_MW.toFixed(2)} MW`],
                ['BAND', `${set.emission.band_GHz} GHz`], ['AREA', `${set.aperture_m2} m²`],
                ['PULSE', `${set.emission.pulse_us} µs / ${set.emission.prf_kHz} kHz`],
                ['BEAM', `${set.beamWidth_deg.toFixed(2)}°`], ['RES', km(set.rangeResolution_km)],
                ['RNG σ', km(set.accuracy_km)], ['BRG σ', `${set.bearingAccuracy_deg}°`],
                ['PROC', set.processing.toUpperCase()], ['MTI', onOff(radar.mti)],
            ];
        }
        case 'fireControl':
        {
            const set = avionics.radar.Set.fireControl;
            return [
                ['RADAR', onOff(radar.fireControlOn)], ['RNG', km(avionics.fireControl.spec.range_km)],
                ['PEAK', `${set.peakPower_kW / 1000} MW`], ['AVG', `${number.format(set.averagePower_kW)} kW`],
                ['DRAW', `${set.emission.draw_MW.toFixed(2)} MW`],
                ['BAND', `${set.emission.band_GHz} GHz`], ['AREA', `${set.aperture_m2} m²`],
                ['DWELL', `${set.dwell_s} / ${set.lockInterval_s} s`],
                ['BEAM', `${set.beamWidth_deg.toFixed(2)}°`], ['RES', km(set.rangeResolution_km)],
                ['RNG σ', km(set.accuracy_km)], ['BRG σ', `${set.bearingAccuracy_deg}°`],
                ['TEMP', `${set.noiseTemperature_K} K`], ['LOSS', `${set.losses_dB} dB`],
                ['CMS', onOff(view.cmsAvailable)], ['LOCK', view.lock ?? 'NONE'],
            ];
        }
        case 'ew':
        {
            const set = avionics.ew.spec.set;
            return [
                ['JAM', onOff(view.ew.jammer)], ['KITS', view.ew.chaff],
                ['RATED', `${set.jammer.power_kW} kW`], ['GAIN', `${set.jammer.gain_dBi} dBi`],
                ['BAND', `${set.emission.band_GHz} GHz`], ['BW', `${set.jammer.bandwidth_MHz} MHz`],
                ['DRFM', onOff(view.ew.drfmActive)], ['GHOSTS', set.drfmGhosts],
                ['DURATION', `${set.drfmActive_s} s`], ['RECHARGE', `${set.drfmReload_s} s`],
                ['EFF', `${Math.round(set.transmitterEfficiency * 100)}%`], ['HOTEL', `${set.hotel_kW} kW`],
                ['DRAW', `${set.emission.draw_MW.toFixed(3)} MW`], ['READY IN', `${Math.ceil(view.ew.drfmReadyIn)} s`],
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
                ['TOTAL', weapons.magazine], ['FREIGHT', `${number.format(ship.payload.cargo_t)} t`],
                ['SIZE', ship.tubeSize ? TorpedoCatalogue.Size(ship.tubeSize).code : '—'],
                ['STOCK', `${number.format(loadoutMass_t({ loadout, tubeSize: ship.tubeSize }))} t`],
            ];
        }
        case 'pds':
        {
            const set = units.weapons.pds.spec.set;
            const pds = weapons.pds;
            return [
                ['MOUNTS', pds.mounts], ['READY', pds.ready],
                ['RNG', km(set.range_km)], ['RELOAD', `${set.reload_s} s`],
                ['PER MT', `${set.magazine_s} s`], ['RELOADING', pds.reloading],
                ['LOADED', `${number.format(pds.loaded_s)} s`], ['RESERVE', `${number.format(pds.reserve_s)} s`],
            ];
        }
        case 'structure':
            return [['RATED', units.hull.structure.spec.maxIntegrity]];
    }
}
