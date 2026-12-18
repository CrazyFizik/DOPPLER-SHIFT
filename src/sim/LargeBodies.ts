/**
 * Large bodies in the fields, shared by the scene that places them and the classifier that has to
 * recognise them. Smaller rocks are the field's clutter. A
 * size class is picked by the logarithm of its population in the main belt, not the population
 * itself, else every body would be small; inside its class a diameter follows the belt's
 * differential power law dN/dD ∝ D^−slope. The top class ends at the belt's largest body. Each
 * body is a real echo, a contact and a shadow: few of them.
 */
export const LARGE_BODIES = {
    classes: [
        { share: 0.49, from_km: 0.2, to_km: 6, slope: 2.3 },
        { share: 0.35, from_km: 6, to_km: 112, slope: 3.2 },
        { share: 0.16, from_km: 112, to_km: 940, slope: 4 },
    ],
    /**
     * The classes in play, one bit per class (bit 0 the smallest); the shares of those left out go
     * to the others. For now 0b011: bodies of 112–940 km are small planets, far brighter than any
     * ship, and wait until the tracker's load with them is measured.
     */
    classMask: 0b011,
    /** Radar albedo: σ = albedo · π D² / 4. */
    albedo: 0.2,
    /** Bodies per field: this many per 1,000 km of field radius, rounded, at least one. */
    per1000km: 1.5,
} as const;

/** One size class of the large bodies. */
export type BodySizeClass = (typeof LARGE_BODIES.classes)[number];

/** The size classes in play and what a body of a given size looks like to radar. */
export class LargeBodies
{
    /** The size classes a mask keeps in play. */
    public static InPlay(mask: number = LARGE_BODIES.classMask): BodySizeClass[]
    {
        return LARGE_BODIES.classes.filter((_size, index) => (mask >> index) & 1);
    }

    /** A body's radar cross-section, m²: σ = albedo · π D² / 4. */
    public static CrossSection(diameter_km: number): number
    {
        return LARGE_BODIES.albedo * Math.PI * (diameter_km * 1_000) ** 2 / 4;
    }
}
