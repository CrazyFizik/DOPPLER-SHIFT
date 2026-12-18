import { eRepairDifficulty } from './enums';

/** Ship damage and recovery. All durations are simulated seconds. */
export const DAMAGE_TUNING = {
    quadrant_deg: 45,
    internalFactor: 0.5,
    damagedOutput: 0.5,
    identificationRate: 0.5,
    damagedFlow: 1.25,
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
