import { eRepairDifficulty } from './enums';

/** Ship damage and recovery. All durations are simulated seconds. */
export const DAMAGE_TUNING = {
    /** Integrity points of a ship per structure^(2/3), t. */
    pointsPerStructure: 60,
    quadrant_deg: 45,
    /** Scale the internal load before comparing it with the section's midpoint resistance. */
    internalFactor: 1,
    /** What a DAMAGED radar, receiver, jammer, RCS, plant, bay, PDS, terminal or habitat still gives. */
    damagedOutput: 3 / 4,
    /** A damaged main engine, shares of the healthy one: less thrust from more propellant. */
    damagedThrust: 4 / 5,
    damagedFlow: 5 / 4,
    identificationRate: 0.5,
    leakPerHour: 0.01,
    airReserve_s: 7_200,
    airLow: 0.25,
    repair_s: { min: 60 * 30, max: 60 * 120 },
    repairFactor: {
        [eRepairDifficulty.Easy]: 0.5,
        [eRepairDifficulty.Normal]: 1,
        [eRepairDifficulty.Hard]: 2,
    },
    evacuation_s: { min: 300, max: 900 },
    blastCountdown_s: { min: 1_800, max: 3_600 },
} as const;
