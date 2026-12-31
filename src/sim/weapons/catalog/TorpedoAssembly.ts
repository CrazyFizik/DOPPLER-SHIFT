import { checkOneOf, dataError } from '../../data';
import { fragmentArea_km2 } from '../physics/fragmentation';
import { eGuidanceMode, eGuidanceLaw } from '../enums';
import type { SeekerComponents, SeekerGeometry, TorpedoBlueprint } from './TorpedoBlueprint';
import { WEAPON_TUNING } from '../tuning';

type Motor = { readonly mass_kg: number; readonly exhaust_kms: number; readonly thrustToWeight: number };
type Tank = { readonly propellant_kg: number; readonly shellFraction: number };

type Budget = { full: number; dry: number; shell: number; payload: number; fragmentMass: number; density: number };

export interface RoundParts
{
    readonly limit: { readonly fullMass_kg: number; readonly structure_kg: number };
    readonly motor: Motor;
    readonly tank: Tank;
    readonly seeker: {
        readonly mass_kg: number;
        readonly receivers: SeekerComponents;
        readonly geometry: SeekerGeometry;
    } | null;
    readonly link: { readonly mass_kg: number; readonly mode: eGuidanceMode.Command | eGuidanceMode.SemiActive } | null;
    readonly computer: {
        readonly mass_kg: number;
        readonly battery_kg: number;
        readonly law: eGuidanceLaw;
        readonly navigationConstant?: number;
    };
    readonly approachFraction: number;
    readonly fuse: { readonly proximity_km: number; readonly closestApproach_km: number };
    readonly warhead: { readonly fragmentRadius_km: number };
}

export type RoundRatings = Omit<TorpedoBlueprint, 'id' | 'code' | 'name' | 'ir' | 'rcs'>;

/** The same mass ledger computes the reference fit, every issued family and experimental combinations. */
export class TorpedoAssembly
{
    private readonly _referenceDensity: number;

    public constructor(reference: RoundParts)
    {
        this._referenceDensity = TorpedoAssembly.Budget(reference).density;
    }

    public Assemble(parts: RoundParts): RoundRatings
    {
        const { motor, tank, seeker, link, computer, limit, fuse, warhead } = parts;
        const { full, dry, shell, payload, fragmentMass, density } = TorpedoAssembly.Budget(parts);
        // Tsiolkovsky uses installed reaction mass. Thrust in kN divided by kg gives km/s².
        const thrust = motor.mass_kg * motor.thrustToWeight * WEAPON_TUNING.assembly.gravity_kms2;
        const deltaV = motor.exhaust_kms * Math.log(full / dry);
        const damage = WEAPON_TUNING.assembly.referenceDamage * (density / this._referenceDensity);
        const midcourse = seeker && link ? { mode: link.mode } : undefined;
        return {
            fullMass_kg: full, dryMass_kg: dry, structure_kg: limit.structure_kg,
            motor: { ...motor, thrust_kN: thrust, accel_kms2: thrust / full, deltaV_kms: deltaV,
                cruise_kms: deltaV * parts.approachFraction },
            tank: { propellant_kg: tank.propellant_kg, shell_kg: shell },
            approachFraction: parts.approachFraction,
            computer_kg: computer.mass_kg, battery_kg: computer.battery_kg,
            law: computer.law, navigationConstant: computer.navigationConstant,
            seeker: seeker?.receivers ?? {}, seekerMass_kg: seeker?.mass_kg ?? 0, seekerGeometry: seeker?.geometry ?? null,
            link, midcourse,
            fuse, warhead: { ...warhead, mass_kg: payload, fragmentMass_kg: fragmentMass, damage },
        };
    }

    private static Budget(parts: RoundParts): Budget
    {
        const { motor, tank, seeker, link, computer, limit, fuse, warhead } = parts;
        const numbers = [limit.fullMass_kg, limit.structure_kg, motor.exhaust_kms, motor.mass_kg, tank.shellFraction,
            tank.propellant_kg, computer.mass_kg, computer.battery_kg, warhead.fragmentRadius_km,
            fuse.proximity_km, fuse.closestApproach_km];
        if (seeker) numbers.push(seeker.mass_kg);
        if (link) numbers.push(link.mass_kg);
        if (numbers.some(value => !(Number.isFinite(value) && value > 0)))
            throw new RangeError('Invalid mass, endurance or geometry');
        if (!(motor.thrustToWeight >= 50 && motor.thrustToWeight <= 60)) throw new RangeError('Invalid motor thrust to weight');
        if (tank.shellFraction >= 1) throw new RangeError('Invalid tank shell fraction');
        const capacity = limit.fullMass_kg;
        const shell = tank.propellant_kg * tank.shellFraction;
        const equipment = limit.structure_kg + motor.mass_kg + shell + (seeker?.mass_kg ?? 0) + (link?.mass_kg ?? 0)
            + computer.mass_kg + computer.battery_kg;
        const payload = capacity - tank.propellant_kg - equipment;
        const dry = equipment + payload;
        const full = dry + tank.propellant_kg;
        if (payload <= 0 || !Number.isFinite(payload)) throw new RangeError('No mass left for the warhead and fuse');
        if (computer.navigationConstant !== undefined && !(Number.isFinite(computer.navigationConstant) && computer.navigationConstant > 0))
            throw new RangeError('Invalid navigation constant');
        if (seeker)
        {
            if (!Object.values(seeker.receivers).some(Boolean)) throw new RangeError('A seeker needs a receiver');
            const { fov_deg: field, gimbalLimit_deg: limitAngle, trackingRate_deg_s: rate } = seeker.geometry;
            if (!(field > 0 && field < 90 && field <= limitAngle && limitAngle <= 90 && rate > 0 && Number.isFinite(rate)))
                throw new RangeError('Invalid seeker geometry');
        }
        if (!seeker && link?.mode !== eGuidanceMode.Command) throw new RangeError('Missing guidance hardware');
        if (link?.mode === eGuidanceMode.SemiActive && !seeker?.receivers.semiActive)
            throw new RangeError('Illumination requires a semi-active receiver');
        if (!(fuse.proximity_km < fuse.closestApproach_km && fuse.closestApproach_km < warhead.fragmentRadius_km))
            throw new RangeError('Expected proximity < closest approach < fragmentation radius');

        const fragmentMass = payload + WEAPON_TUNING.assembly.fragmentShare * equipment;
        const density = fragmentMass / fragmentArea_km2(fuse.proximity_km, warhead.fragmentRadius_km);
        return { full, dry, shell, payload, fragmentMass, density };
    }

    /** Check standard and larger game models against the same catalogue constraints. */
    public static Validate(file: string, id: string, spec: TorpedoBlueprint): void
    {
        const { motor, warhead, fuse, fullMass_kg, dryMass_kg, navigationConstant } = spec;
        if (navigationConstant !== undefined && (!Number.isFinite(navigationConstant) || navigationConstant <= 0))
            dataError(file, `${id}.navigationConstant`, 'expected a finite positive gain');
        checkOneOf(file, `${id}.law`, spec.law, Object.values(eGuidanceLaw));
        for (const [field, value] of Object.entries({ fullMass_kg, dryMass_kg, ...motor, ...warhead, ...fuse, ir: spec.ir, rcs: spec.rcs }))
        {
            if (!(value > 0 && Number.isFinite(value))) dataError(file, `${id}.${field}`, 'expected positive value');
        }
        const drySum = spec.structure_kg + spec.computer_kg + spec.battery_kg + spec.seekerMass_kg + (spec.link?.mass_kg ?? 0)
            + spec.tank.shell_kg + motor.mass_kg + warhead.mass_kg;
        if (!(dryMass_kg < fullMass_kg && Math.abs(drySum - dryMass_kg) < 1e-8
            && Math.abs(dryMass_kg + spec.tank.propellant_kg - fullMass_kg) < 1e-8
            && Math.abs(Math.log(fullMass_kg / dryMass_kg) * motor.exhaust_kms - motor.deltaV_kms) < 1e-8))
            dataError(file, `${id}.dryMass_kg`, 'expected the installed mass and impulse budget');
        if (!(fuse.proximity_km < fuse.closestApproach_km && fuse.closestApproach_km < warhead.fragmentRadius_km))
            dataError(file, `${id}.fuse.closestApproach_km`, 'expected proximity < closest approach < fragmentation radius');
    }
}
