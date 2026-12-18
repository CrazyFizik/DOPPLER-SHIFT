import { createRng, mix } from '../../sim/rng';
import { eSide } from '../../sim/ship/enums';
import { add, fromAngle, type Vec2 } from '../../sim/vec';
import type { Base, Lane, SectorMap } from '../sectorMap';
import { eBaseKind } from '../enums';
import { eCeresPort } from './enums';
import { CERES } from './tuning';

export interface StationOrbit
{
    readonly Base: number;
    readonly Radius_km: number;
    readonly Phase: number;
    readonly Rate: number;
}

/** A co-moving sector around Ceres. The distant belt installations are fixed on this chart. */
export class CeresChart
{
    public readonly Center: Vec2;
    public readonly Map: SectorMap;
    public readonly Orbits: readonly StationOrbit[];
    private readonly _depths: number[];
    public readonly FieldAnchors: readonly Vec2[];

    public constructor(seed: number)
    {
        const random = createRng(mix(seed, 4401));
        const between = (range: readonly [number, number]): number => range[0] + random() * (range[1] - range[0]);
        const angle = (): number => 2 * Math.PI * random();
        const axis = angle();
        this.Center = fromAngle(axis, between(CERES.navyRange));
        const outskirts = (turn: number): Vec2 => add(this.Center,
            fromAngle(axis + turn + (random() - 0.5) * CERES.crossAngle, between(CERES.civilRange)));
        const bases: Base[] = [];
        const station = (name: string, pos: Vec2, side = eSide.Neutral): void =>
        {
            const kind = side === eSide.Neutral ? eBaseKind.Port
                : side === eSide.Blue ? eBaseKind.NavalBase : eBaseKind.FleetBase;
            bases.push({ id: bases.length, name, pos, side, kind, radius_km: side === eSide.Neutral ? 12 : 40, garrison: [] });
        };
        station('New Khiva', { x: 0, y: 0 }, eSide.Blue);
        station('Crown Haven', add(this.Center, fromAngle(axis, between(CERES.navyRange))), eSide.Red);
        station('Merv', outskirts(Math.PI / 2));
        station('Termez', outskirts(-Math.PI / 2));
        const names = ['Occator', 'Dawn', 'Haulani'];
        this.Orbits = CERES.orbits.map((radius, i) =>
        {
            const index = bases.length;
            station(names[i], { ...this.Center });
            return { Base: index, Radius_km: radius, Phase: angle(), Rate: Math.sqrt(CERES.mu / radius ** 3) };
        });
        const lanes: Lane[] = [];
        for (const orbit of this.Orbits)
        {
            for (let to = eCeresPort.Khiva; to <= eCeresPort.Termez; to++)
            {
                lanes.push({ from: orbit.Base, to });
            }
        }
        this.Map = { axis, radius_km: CERES.chartRadius, bases, lanes, fallback: false };
        this.Update(0);
        // Each terminal has a reporting distance. Draw it separately from the orbit and field streams.
        const depth = createRng(mix(seed, 6403));
        const [inner, outer] = CERES.approachRange;
        this._depths = bases.map(() => Math.round(inner + (outer - inner) * depth()));
        // Keep one local cluster at Khiva and place the other three on distinct trade roads.
        const turn = Math.floor(random() * 4);
        this.FieldAnchors = [bases[eCeresPort.Khiva].pos, ...this.Orbits.map((orbit, i) =>
        {
            const source = bases[orbit.Base].pos;
            const end = bases[(turn + i) % 4].pos;
            const share = 0.4 + 0.2 * random();
            return { x: source.x + (end.x - source.x) * share, y: source.y + (end.y - source.y) * share };
        })];
    }

    /** The port's reporting line on a real passage. Keep the two end watches distinct. */
    public Approach(port: number, origin: Vec2, outbound = false): Vec2
    {
        const end = this.Map.bases[port].pos;
        const distance = Math.hypot(end.x - origin.x, end.y - origin.y);
        const fraction = Math.min(0.45, this._depths[port] / Math.max(1, distance));
        const k = outbound ? fraction : 1 - fraction;
        return { x: origin.x + k * (end.x - origin.x), y: origin.y + k * (end.y - origin.y) };
    }

    public Position(orbit: StationOrbit, time: number): Vec2
    {
        return add(this.Center, fromAngle(orbit.Phase + orbit.Rate * time, orbit.Radius_km));
    }

    /** Absolute phase prevents integration drift, including after a change of simulation step. */
    public Update(time: number): void
    {
        for (const orbit of this.Orbits)
        {
            const port = this.Map.bases[orbit.Base];
            const position = this.Position(orbit, time);
            port.pos.x = position.x;
            port.pos.y = position.y;
            const velocity = port.velocity ??= { x: 0, y: 0 };
            velocity.x = -(position.y - this.Center.y) * orbit.Rate;
            velocity.y = (position.x - this.Center.x) * orbit.Rate;
        }
    }
}
