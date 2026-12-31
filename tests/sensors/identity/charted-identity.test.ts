import { expect, test } from 'vitest';
import { addStationBeacons, sandboxEnvironment } from '../../../src/game/sandboxScene';
import { generateSectorMap, type SectorMap } from '../../../src/game/sectorMap';
import { ChartCaptions } from '../../../src/render/ChartCaptions';
import { ContactLabelLayout } from '../../../src/render/ContactLabelLayout';
import { drawSectorChart } from '../../../src/render/sectorChart';
import { CONTACT_COLORS } from '../../../src/render/tracks';
import { ChartedIdentity, type IChartEntry } from '../../../src/sim/sensors/picture/ChartedIdentity';
import { eStandardIdentity, eBroadcastRole, eCategory, eObjectKind } from '../../../src/sim/sensors/enums';
import { createEncounter, emptyEnvironment, stepEncounter } from '../../../src/sim/ship/encounter';
import { eSide } from '../../../src/sim/ship/enums';
import { createSpaceShip, PlayerHelm } from '../../../src/sim/ship/spaceShip';
import { shipView } from '../../../src/sim/ship/view';

function labels(map: SectorMap, chart: readonly IChartEntry[], selected: number | null)
{
    const labels: { text: string; color: string }[] = [];
    const captions = new ChartCaptions();
    const camera = { center: { x: 0, y: 0 }, widthPx: 800, heightPx: 600, kmPerPx: 3 * map.radius_km / 600, followOffset: null };
    const canvas = new Proxy({
        fillStyle: '',
        measureText: (value: string) => ({ width: value.length }),
        fillText(text: string) { labels.push({ text, color: this.fillStyle }); },
    }, { get: (object, key) => Reflect.get(object, key) ?? (() => {}) });
    drawSectorChart(canvas as unknown as CanvasRenderingContext2D,
        camera, map, captions, selected, null, chart);
    captions.Draw(canvas as unknown as CanvasRenderingContext2D, new ContactLabelLayout(camera));
    return labels;
}

test('a charted station and its beacon share one label and the current public affiliation', () =>
{
    const map = generateSectorMap(7);
    const environment = emptyEnvironment();
    addStationBeacons(environment, map.bases);
    const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const view = () => shipView(player, null, 0, environment);
    const initial = view();
    const base = map.bases[0];
    const name = base.name.toUpperCase();
    expect(initial.tracks).toHaveLength(0);
    expect(initial.charted).toHaveLength(map.bases.length);
    expect(initial.charted[0]).toStrictEqual({ category: eCategory.Beacon, pos: base.pos, side: eSide.Blue });
    expect(initial.charted[0].pos).not.toBe(base.pos);
    expect(initial.charted[0].pos).not.toBe(environment.objects[0].chart!.pos);
    expect(labels(map, initial.charted, null).map(l => l.text)).toEqual(map.bases.map(b => b.name.toUpperCase()));
    expect(labels(map, [], base.id)[0].text).toBe(name);
    const selected = labels(map, initial.charted, base.id);
    expect(selected).toHaveLength(map.bases.length);
    expect(selected[0]).toEqual({ text: name + ' NAV', color: CONTACT_COLORS[eStandardIdentity.Friend] });

    base.side = eSide.Red;
    const later = view();
    expect(initial.charted[0].side).toBe(eSide.Blue);
    expect(later.charted[0].side).toBe(eSide.Red);
    expect(labels(map, later.charted, base.id)[0].color).toBe(CONTACT_COLORS[eStandardIdentity.Hostile]);
});

test('an abandoned buoy has a public position and label without a claimed owner', () =>
{
    const environment = sandboxEnvironment();
    const chart = ChartedIdentity.Entries(environment.objects);
    expect(chart).toHaveLength(1);
    const [entry] = chart;
    expect(entry.category).toBe(eCategory.JammerBuoy);
    expect(entry.side).toBeUndefined();
    const buoy = environment.objects.find(object => object.chart)!;
    const original = { ...entry.pos };
    buoy.id += 100;
    buoy.pos.x += 100;
    buoy.jamming = 0;
    expect(ChartedIdentity.Entries(environment.objects)[0].pos).toEqual(original);
    expect(entry.pos).toEqual(original);
    const marks = labels(generateSectorMap(7), chart, null).filter(label => label.text.includes('EW BUOY'));
    expect(marks).toEqual([{ text: 'EW BUOY', color: CONTACT_COLORS[eStandardIdentity.Unknown] }]);
});

test.each([eObjectKind.Beacon, eObjectKind.JammerBuoy] as const)('an uncharted %s cannot declare itself through a private kind or id', kind =>
{
    const environment = emptyEnvironment();
    const player = createSpaceShip(1, { side: eSide.Blue, hullNumber: 11 }, new PlayerHelm());
    const pos = { x: 4_500, y: 2_000 };
    const unlisted = { id: 900, kind, pos, vel: { x: 0, y: 0 }, ir: 0, rcs: 0 } as const;
    environment.objects.push(unlisted);
    addStationBeacons(environment, [{ pos, side: eSide.Neutral }]);
    const encounter = createEncounter(7, [player], environment);
    stepEncounter(encounter, 1);
    const view = shipView(player, null, 1, environment);
    expect(view.charted).toStrictEqual([{ category: eCategory.Beacon, pos, side: eSide.Neutral }]);
    const signatures = encounter.snapshot.filter(s => s.kind !== eObjectKind.Ship);
    const unlistedSignature = signatures.find(s => s.id === unlisted.id);
    expect(unlistedSignature).toBeDefined();
    expect(unlistedSignature!.broadcastRole).toBeUndefined();
    expect(signatures.filter(s => s.broadcastRole === eBroadcastRole.Nav)).toHaveLength(1);
});
