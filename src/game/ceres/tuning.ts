/** Orbital radii of the three depots from the centre of Ceres, km. */
const ORBITS = [4_870, 14_000, 58_000] as const;
/** The sector's own unit of separation. Radar, ESM and identification reach no farther; only heat does. */
const HORIZON = 90_000;
/**
 * Every station stands outside another installation's radar and radio picture by at least the depot
 * orbit it must hide: the inner depots always, Haulani at the far bound. Neither navy ranges the
 * other's berth, a depot or a free port from home. A burn there can still show as a bearing.
 */
const STATION_RANGE = [HORIZON + ORBITS[1], HORIZON + ORBITS[2]] as const;
/** A fresh detail enters this far from its own base, just outside the contact field. */
const RELIEF_RANGE = 105_000;

/** Distances in km, times in simulated seconds. All speeds in km/s. */
export const CERES = {
    mu: 62.63,
    radius: 470,
    /** Ceres's heliocentric orbit: the Sun's GM (km³/s²), semi-major axis and eccentricity. */
    sunMu: 1.32712440018e11,
    semiMajorAxis: 414_000_000,
    eccentricity: 0.0785,
    /** The farthest station plus the relief entry beyond it. */
    chartRadius: 2 * STATION_RANGE[1] + RELIEF_RANGE,
    navyRange: STATION_RANGE,
    civilRange: STATION_RANGE,
    crossAngle: 0.32,
    orbits: ORBITS,
    review: 600,
    stationRadius: 1_000,
    stationSpeed: 0.32,
    refitReserve: 0.995,
    /** A captain takes the ship home once any section is below this share of its integrity. */
    refitIntegrity: 0.5,
    serviceSeconds: 1_800,
    area: 26_000,
    watch: 7_200,
    maxWait: 7_200,
    crossingGrace: 7_200,
    threatLife: 28_800,
    /** Fleet reports drawn on a chart at a time, the newest ones. */
    chartedReports: 5,
    minimumTenure: 10_800,
    response: 43_200,
    rise: 5 * 86_400,
    initialPressure: 0.08,
    disruption: 0.18,
    reserveMargin: 0.72,
    departure: 6_000,
    departureRadius: 2_000,
    /**
     * Order distance tiers measured from the group. Near leaves surround a port or a branch
     * node, far branches link them, and deep legs reach the contact horizon. A deep order
     * reaches the player as a chain of far checkpoints.
     */
    near: [15_000, 30_000],
    far: [30_000, 45_000],
    deep: [45_000, HORIZON],
    /** A checkpoint counts as passed within this distance. The plotted course flies through it. */
    checkpointRadius: 2_000,
    /** Each terminal's reporting line lies in the near tier. */
    approachRange: [15_000, 30_000],
    /** Local duties for detached groups span the near and far tiers. */
    localRange: [15_000, 45_000],
    /** The opening ambush waits beyond the reach of the harbour watch and inside the road survey. */
    forwardRange: [26_000, 36_000],
    forwardSpread: [2_500, 6_000],
    forwardWatch: 21_600,
    advisory: 7_200,
    relayTrials: 24,
    approachRadius: 10_000,
    approachWatch: 2_700,
    approachScore: 5,
    picketRange: 7_500,
    supportRange: [12_000, 20_000],
    wingOffset: 140,
    escortOffset: 560,
    laneShare: 0.55,
    /** One sailing at berth, one before the crossing and one on final approach. */
    openingPhases: [[0, 0], [0.16, 0.31], [0.76, 0.90]],
    reportingShares: [0.25, 0.75],
    coverageLife: 86_400,
    offensiveThreshold: 0.18,
    observedStrength: 95,
    reportInterval: 300,
    lowReserve: 0.32,
    minReserve: 0.12,
    /** Commissioning ceilings include the flagship under human command. Actual departures fix both budgets. */
    openingHulls: { Republic: 4, Empire: 12 },
    shipsMax: 20,
    reliefRange: RELIEF_RANGE,
    replacementDelay: 64_800,
    rendezvous: 9_000,
    dangerLife: 259_200,
    convoyServiceReserve: 0.52,
    approachCooldown: 7_200,
    scorePerWatch: 10,
    incidentCost: 4,
    incidentPenalty: 100,
    ratingPerPoint: 10,
    stockCap: 6,
    cargoLots: 4,
    insureAt: 1,
    consumptionPeriod: 2 * 86_400,
    production: 28_800,
    creditPeriod: 86_400,
    /** F11's staff discounts a duty by its flight time against this interval: two minutes at ×60. */
    pace: 7_200,
    /** A search, escort or interdiction stands this many times the routine interval. */
    eventPace: 4,
    allowance: 24,
    serviceCost: 2,
    freight: 6,
    supplyPrice: 2,
    escortFee: 2,
    newsLimit: 32,
    historyLimit: 36,
} as const;

/** MAP field of view. Widths describe the chart between its left and right edges. */
export const ASTRO_VIEW = {
    minWidth_km: 150_000,
    sectorStep_km: 50_000,
    orbitStep_km: 10_000,
    orbitSpan_km: 145_000,
    outerMargin: 1.5,
    padX_px: 136,
    padY_px: 94,
    orbitPad_px: 50,
} as const;
