import type { InstallationId } from '../sim/ship/equipment';

/** ENG, repair clocks and bridge reports use the same short name for each installation. */
export const EquipmentLabels = {
    esm:         { Code: 'ESM',    Name: 'Electronic Support Measures' },
    irst:        { Code: 'IRST',   Name: 'Infrared Search and Track' },
    pcl:         { Code: 'PCL',    Name: 'Passive Coherent Location' },
    radar:       { Code: 'NSR',    Name: 'Navigation and Search Radar' },
    fireControl: { Code: 'FCR',    Name: 'Fire Control Radar' },
    ew:          { Code: 'EW',     Name: 'Electronic Warfare' },
    computer:    { Code: 'FCC',    Name: 'Flight Control Computer' },
    cms:         { Code: 'CMS',    Name: 'Combat Management System' },
    habitat:     { Code: 'HAB',    Name: 'Habitat' },
    comms:       { Code: 'COMMS',  Name: 'Communications Terminal' },
    bay:         { Code: 'BAY',    Name: 'Mission Bay' },
    cmee:        { Code: 'CMEE',   Name: 'Countermeasure Ejection Equipment' },
    pds:         { Code: 'PDS',    Name: 'Point Defence System' },
    rcs:         { Code: 'RCS',    Name: 'Reaction Control System' },
    tank:        { Code: 'FUEL',   Name: 'Fuel System' },
    powerPlant:  { Code: 'PWR',    Name: 'Power Plant' },
    mainEngine:  { Code: 'ENGINE', Name: 'Main Engine' },
    structure:   { Code: 'HULL',   Name: 'Hull Structure' },
} as const satisfies Record<InstallationId, { Code: string; Name: string }>;
