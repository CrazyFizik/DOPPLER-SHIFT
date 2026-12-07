// Physical signatures, observation provenance and the observer contact picture.
// Dependency-free definitions. Stable values and usage guide: ../../ENUMS.md.

/** Fire-control operating state, independent of the search radar. */
export enum eFireControlMode {
  Off = 'OFF',
  Standby = 'STBY',
  Track = 'TRACK',
  Illuminate = 'ILLUM',
}

/** Physical object kind in simulation truth, never a sensor conclusion. Values are stable serialized identifiers. */
export enum eObjectKind {
  /** A spacecraft represented by the ship simulation. */
  Ship = 'ship',
  /** A natural solid body. */
  Asteroid = 'asteroid',
  /** A charted navigation transmitter. */
  Beacon = 'beacon',
  /** An independent electronic-warfare transmitter. */
  JammerBuoy = 'jammerBuoy',
  /** A radar-reflecting dipole cloud. */
  Chaff = 'chaff',
  /** A hot infrared decoy. */
  Flare = 'flare',
  /** A guided weapon in flight. */
  Torpedo = 'torpedo',
  /** A fragment left by a destroyed spacecraft. */
  Debris = 'debris',
}

/** Public role announced by radio, without revealing affiliation. Stable values are the display codes. */
export enum eBroadcastRole {
  /** A charted navigation or electronic-warfare transmitter. */
  Nav = 'NAV',
  /** A ship transmission; its hull and navy still require identification evidence. */
  Ship = 'SHIP',
}

/**
 * The calibrated spectrum of the brightest heat source (§5.2): a nuclear/fusion drive, a chemical
 * motor, a flare's black body, or a ship's cool radiators. Values are stable serialized identifiers.
 */
export enum eSpectralClass {
  /** Nuclear-plume proxy, including hot hydrogen and hot water; not a physical spectral-line model. */
  Ntr = 'ntr',
  /** Hot fusion-drive exhaust; a broad game spectral family, not a fuel assay. */
  Fusion = 'fusion',
  /** Chemical rocket exhaust, including a burning torpedo motor. */
  Chemical = 'chemical',
  /** Thermal countermeasure radiation. */
  Flare = 'flare',
  /** Waste heat from a ship's radiators. */
  Radiator = 'radiator',
}

/** Spectral groups used in track association and classification. Values are stable serialized identifiers. */
export enum eSpectralGroup {
  /** A nuclear drive or ship radiator; both support the vessel hypothesis. */
  Ship = 'ship',
  /** A chemical motor, as used by torpedoes. */
  Motor = 'motor',
  /** A hot decoy flare. */
  Flare = 'flare',
}

/** Radio emitters ESM distinguishes by their pattern. Stable serialized values also label its evidence. */
export enum eEmitterKind {
  /** Active search radar illumination. */
  Radar = 'radar',
  /** Directed fire-control illumination; hearing it implies a LOCK on this receiver. */
  FireControl = 'fc',
  /** Electronic-warfare noise or deception transmission. */
  Jammer = 'jammer',
  /** Identification interrogation burst in the emitting navy's mode. */
  Iff = 'iff',
  /** Identification reply burst on the shared transponder mode. */
  Transponder = 'xpdr',
  /** Active torpedo seeker transmission. */
  Seeker = 'seeker',
  /** Weak unintended RF leakage from powered equipment, resolved as measured frequency lines. */
  Equipment = 'equipment',
}

/** Origin of a ranged observation. Values are stable serialized sensor identifiers. */
export enum eRangeSensor {
  /** Echo measured by our own active radar. */
  Radar = 'radar',
  /** Bistatic echo measured from another transmitter's illumination. */
  Passive = 'passive',
}

/** Origin of a bearing observation. Values are stable serialized sensor identifiers. */
export enum eBearingSensor {
  /** Electronic support receiver: radio emissions and their carrier Doppler. */
  Esm = 'esm',
  /** Infrared search and track: heat sources and their spectra. */
  Ir = 'ir',
}

/**
 * How bearing-only tracks take intercepts, confirm and are lost (sensor-model §5.3). Values are
 * stable serialized identifiers.
 */
export enum eBearingTracking {
  /** The default: gated centroid per look, group merging, phosphor-like glow for confirmation and loss. */
  Centroid = 'centroid',
  /** Kept for comparison: greedy nearest-neighbour association, M of N confirmation and sequential missed-look evidence. */
  NearestNeighbour = 'nearestNeighbour',
}

/**
 * How a bearing-only track smooths its line of sight (sensor-model §5.3). Values are stable
 * serialized identifiers.
 */
export enum eBearingFilter {
  /** The default: a fading-memory alpha-beta-gamma filter on bearing, its rate and acceleration, inside a set tracking gate. */
  AlphaBetaGamma = 'alphaBetaGamma',
  /** A Kalman filter on bearing, its rate and acceleration: each intercept weighed by its own error, its gate its innovation, bounded. */
  Kalman = 'kalman',
  /** Kept for comparison: an interacting multiple model of a steady and a turning bearing. */
  Imm = 'imm',
}

/** Observation sources contributing to a track. Stable values are the bridge source-lamp codes. */
export enum eTrackSource {
  /** Own active radar supplied a ranged plot. */
  Radar = 'R',
  /** Passive radar supplied a bistatic ranged plot. */
  Passive = 'P',
  /** ESM supplied a radio-emitter bearing. */
  Esm = 'E',
  /** IRST supplied a heat-source bearing. */
  Infrared = 'I',
}

/** Installed sensor roles used by sensors.json and the damage system. Values are stable serialized keys. */
export enum eSensorUnitKey {
  /** Combat management system: track processing and contact identification. */
  Cms = 'cms',
  /** Electronic support receiver: passive radio observations. */
  Esm = 'esm',
  /** Infrared search and track: passive heat observations. */
  Irst = 'irst',
  /** Passive coherent location: ranged echoes of other transmitters. */
  Pcl = 'pcl',
}

/** Tracker lifecycle, distinct from the bridge's eTrackMode. Values are stable serialized identifiers. */
export enum eTrackStatus {
  /** Observations exist, but the confirmation test has not passed. */
  Tentative = 'tentative',
  /** The contact is established and still has a recent observation. */
  Confirmed = 'confirmed',
  /** The contact is remembered without a recent observation. */
  Coasting = 'coasting',
  /** The retention deadline passed; its last position is displayed temporarily. */
  Lost = 'lost',
}

/**
 * What holds a contact now (§7.1), shown on the contact list and the card. Serialized values are
 * the stable display codes.
 */
export enum eTrackMode {
  /** Tentative: a raw echo (an anonymous dot) or a raw bearing, its score below confirmation. */
  Tentative = 'TEN',
  /** Acquiring: a confirmed ranged track still proving a steady echo; a place, no course. */
  Acquiring = 'ACQ',
  /** Tracking: a steady ranged echo; course, speed and CPA once the velocity is known. */
  Tracking = 'TRK',
  /** Bearing only: a confirmed ESM or IR track with no range. */
  Bearing = 'BRG',
  /** Passive: a former TRK held now by bearings alone, its range dead-reckoned. */
  Passive = 'PSV',
  /** Dead reckoning: no sensor holds it; a virtual target carried along its last velocity. */
  DeadReckoning = 'DR',
  /** Datum: the place of last contact and how far it could be from it; even the direction is lost. */
  Datum = 'DATUM',
  /** Lost: forgotten, shown greyed at its last place for a while. */
  Lost = 'LOST',
}

/** A change in the contact picture the CMS calls out to the bridge. Stable serialized values. */
export enum eContactCall {
  /** A track was confirmed for the first time. */
  New = 'new',
  /** Its class became firm. */
  Classified = 'classified',
  /** Its standard identity became hostile, friend or neutral. */
  Identified = 'identified',
  /** The track passed its retention deadline. */
  Lost = 'lost',
}

/** Observed battle damage assessment. Stable serialized values are the bridge display codes. */
export enum eAssessment {
  /** An impact was observed, without confirmation of destruction. */
  Hit = 'HIT',
  /** The struck contact has remained silent and shown no further drive plume. */
  Mia = 'MIA',
  /** A destruction flash was observed on the contact's bearing. */
  Kia = 'KIA',
}

/** First rung of the evidence-based classification ladder. Stable serialized values are the display codes. */
export enum eCategory {
  /** A spacecraft, before its rank, class and hull are identified. */
  Vessel = 'VESSEL',
  /** A weapon in flight, with a torpedo type as its next classification rung. */
  Ordnance = 'ORDNANCE',
  /** A radar or infrared countermeasure. */
  Decoy = 'DECOY',
  /** A natural solid body. */
  Rock = 'ROCK',
  /** A fragment consistent with a destroyed spacecraft. */
  Debris = 'DEBRIS',
}
