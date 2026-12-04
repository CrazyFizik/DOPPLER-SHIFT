/** Hull categories used in design templates. */
export enum TemplateClass {
  BB = 'BB', CC = 'CC', DD = 'DD', FF = 'FF', FS = 'FS',
  PP = 'PP', PG = 'PG', PB = 'PB', PC = 'PC', PT = 'PT',
}

export enum TemplateField {
  Displacement = 'displacement',
  Size = 'size',
  Quarters = 'quarters',
  Twr = 'twr',
  Spin = 'spin',
  Power = 'power',
  Missiles = 'missiles',
  MainGun = 'mainGun',
  Pd = 'pd',
}

export const TEMPLATE_FIELDS: readonly TemplateField[] = Object.values(TemplateField);

type NumericTemplateClass = TemplateClass.FS | TemplateClass.FF | TemplateClass.CC;
type DesignTemplate = Readonly<Record<TemplateField, readonly [min: number, max: number]>>;

/** Design ranges for corvettes, frigates and cruisers. Displacement, spin and power use design ratings. */
export const SHIP_TEMPLATES = {
  [TemplateClass.FS]: {
    displacement: [500, 2000], size: [60, 100], quarters: [30, 90],
    twr: [1, 3], spin: [2, 3], power: [1000, 12000],
    missiles: [4, 8], mainGun: [57, 100], pd: [1, 2],
  },
  [TemplateClass.FF]: {
    displacement: [2000, 8000], size: [75, 150], quarters: [100, 300],
    twr: [2, 4], spin: [1, 2], power: [2000, 24000],
    missiles: [8, 16], mainGun: [76, 130], pd: [2, 6],
  },
  [TemplateClass.CC]: {
    displacement: [8000, 32000], size: [150, 300], quarters: [480, 900],
    twr: [2, 4], spin: [0.5, 1.5], power: [30000, 180000],
    missiles: [16, 32], mainGun: [130, 130], pd: [6, 6],
  },
} as const satisfies Record<NumericTemplateClass, DesignTemplate>;

interface ClassDefinition {
  readonly title: string;
  readonly role: string | null;
  readonly ranges: DesignTemplate | null;
  /** Approximate dimensions of example vessels. */
  readonly dimensions: string | null;
}

export const CLASS_TEMPLATES = {
  [TemplateClass.BB]: { title: 'Battleship', role: 'Capital', ranges: null, dimensions: null },
  [TemplateClass.CC]: {
    title: 'Cruiser', role: 'Strike', ranges: SHIP_TEMPLATES.CC, dimensions: '140 m or longer',
  },
  [TemplateClass.DD]: {
    title: 'Destroyer', role: 'Combat', ranges: null, dimensions: 'About 95–140 m, 5,000–15,000 t',
  },
  [TemplateClass.FF]: {
    title: 'Frigate', role: 'Escort', ranges: SHIP_TEMPLATES.FF, dimensions: 'About 75–150 m, 2,500–7,500 t',
  },
  [TemplateClass.FS]: {
    title: 'Corvette/Escort', role: 'Patrol', ranges: SHIP_TEMPLATES.FS, dimensions: 'About 60–100 m, 1,000–2,500 t',
  },
  [TemplateClass.PP]: { title: 'Patrol Vessel', role: null, ranges: null, dimensions: null },
  [TemplateClass.PG]: { title: 'Patrol Ship', role: null, ranges: null, dimensions: '45–85 m' },
  [TemplateClass.PB]: { title: 'Patrol Boat', role: null, ranges: null, dimensions: 'Under 45 m' },
  [TemplateClass.PC]: { title: 'Patrol Craft', role: null, ranges: null, dimensions: '35–55 m' },
  [TemplateClass.PT]: { title: 'Torpedo Patrol Craft', role: null, ranges: null, dimensions: '20–30 m' },
} as const satisfies Record<TemplateClass, ClassDefinition>;
