/** One palette and one face for the whole bridge, and the effects that run on the wall clock. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import palettes from '../data/palettes.json';
import { Palette } from '../src/game/Palette';
import { CONTACT_COLORS } from '../src/game/ContactSymbol';
import { eBaseKind } from '../src/game/enums';
import { drawRwrBearings, RWR_COLORS } from '../src/render/receiverWarning';
import { TubeGlass } from '../src/render/TubeGlass';
import { eStandardIdentity } from '../src/sim/sensors/enums';
import { ePowerState, eSide } from '../src/sim/ship/enums';
import type { ShipView } from '../src/sim/ship/view';
import { NAV_BLANK_CARD, navContactDetails } from '../src/ui/navContactCard';
import { ContactCard } from '../src/ui/panels/ContactCard';

// Vitest hands style sheets over empty, so the files are read from the disk.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SOURCES = Object.fromEntries([...['ui', 'render', 'game', 'audio'].flatMap(folder =>
    readdirSync(join(ROOT, 'src', folder), { recursive: true, encoding: 'utf8' }).map(name => join('src', folder, name))),
join('src', 'main.ts'), join('src', 'style.css'), 'index.html']
    .filter(name => /\.(ts|css|html)$/.test(name)).map(name => [name.replaceAll('\\', '/'), readFileSync(join(ROOT, name), 'utf8')]));

function writers(pattern: RegExp): string[]
{
    return Object.entries(SOURCES).flatMap(([name, text]) => text.split(/\r?\n/).filter(line => pattern.test(line)).map(line => name + ': ' + line.trim()));
}

afterEach(() =>
{
    Palette.Select('green');
    vi.unstubAllGlobals();
});

test('every palette names the same sixteen colours', () =>
{
    expect(Object.keys(SOURCES).length).toBeGreaterThan(60);
    expect(SOURCES['src/style.css']).toContain('--tint');
    const names = Object.keys(palettes.green.colors);
    expect(names).toHaveLength(16);
    for (const { colors } of Object.values(palettes))
    {
        expect(Object.keys(colors)).toEqual(names);
        for (const color of Object.values(colors)) expect(color).toMatch(/^#[0-9a-f]{6}$/);
        expect(new Set(Object.values(colors)).size).toBe(16);
    }
});

test('no bridge file writes a colour or a face of its own', () =>
{
    expect(writers(/#[0-9a-f]{6}\b|#[0-9a-f]{8}\b|: *#[0-9a-f]{3}\b|'#[0-9a-f]{3}'|\b(rgba?|hsla?)\(/i)).toEqual([]);
    expect(writers(/\.font\s*=/).filter(line => !line.includes('Typeface.Of(') && !line.includes('WarningFont'))).toEqual([]);
});

test('a contact and a warning take the colours of the chosen palette at once', () =>
{
    expect(CONTACT_COLORS[eStandardIdentity.Hostile]).toBe(palettes.green.colors.red);
    Palette.Select('amber');
    expect(CONTACT_COLORS[eStandardIdentity.Hostile]).toBe(palettes.amber.colors.red);
    expect(RWR_COLORS.lock).toBe(palettes.amber.colors.amber);
    expect(Palette.Fade('#102030', 0.5)).toBe('#10203080');
});

test('NAV recolours the existing card and badge once when the palette changes with the same selection', () =>
{
    const setProperty = vi.fn(), setAttribute = vi.fn();
    const element = () =>
    {
        const attributes = new Map<string, string>();
        return { textContent: '', title: '', childElementCount: 0, children: [], append() {}, style: { setProperty }, hidden: false,
            classList: { contains: () => false, toggle() {} }, getAttribute: (name: string) => attributes.get(name) ?? null,
            setAttribute(name: string, value: string) { attributes.set(name, value); setAttribute(name, value); }, removeAttribute() {} };
    };
    vi.stubGlobal('document', { createElement: element });
    const card = new ContactCard('nav-contact-details', NAV_BLANK_CARD, element() as unknown as HTMLElement);
    const view = { own: { pos: { x: 0, y: 0 } } } as ShipView;
    const base = { id: 1, name: 'Port', kind: eBaseKind.Port, side: eSide.Neutral, pos: { x: 1, y: 0 }, radius_km: 1, garrison: [] };
    const update = () => card.Update(navContactDetails(view, { kind: 'base', number: base.id }, [base]));

    update();
    Palette.Select('amber');
    update();
    update();
    const inks = [palettes.green.colors.white, palettes.amber.colors.white];
    expect(setProperty.mock.calls).toEqual(inks.map(ink => ['--contact-ink', ink]));
    expect(setAttribute.mock.calls.filter(([name]) => name === 'style')).toEqual(inks.map(ink => ['style', 'color: ' + ink]));
});

test('the dashes of a lock and of a launch run towards our ship, and stand still when switched off', () =>
{
    const offsets = (now?: number, launch = false): number[] =>
    {
        const seen: number[] = [];
        const ctx = { lineDashOffset: 0, save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() { seen.push(this.lineDashOffset); } };
        const rwr = { lockBearings: launch ? [] : [1], launchBearings: launch ? [1] : [], seekerBearings: launch ? [2] : [] };
        drawRwrBearings(ctx as unknown as CanvasRenderingContext2D, { x: 0, y: 0 }, { rwr } as unknown as ShipView, 100, now);
        return seen;
    };
    expect(offsets()).toEqual([0]);
    // The line starts at our ship, so a growing offset moves the pattern to us.
    expect(offsets(200)[0]).toBeGreaterThan(offsets(100)[0]);
    const [round, seeker] = offsets(100, true);
    expect(round).toBe(seeker);
    expect(round).toBeGreaterThan(offsets(100)[0]);
});

test('the tube folds up before the word appears, opens again with the power and shows the hit only on a live picture', () =>
{
    let pictures: number[][] = [], words: string[] = [];
    const canvas = { width: 100, height: 80 };
    const ctx = { canvas, save() {}, restore() {}, fillRect() {}, strokeRect() {}, measureText: () => ({ width: 40 }),
        drawImage(...a: number[]) { pictures.push(a.slice(1)); }, fillText(text: string) { words.push(text); } } as unknown as CanvasRenderingContext2D;
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }) }) });
    const glass = new TubeGlass();
    const dark = (now: number) => { pictures = []; words = []; glass.DrawDark(ctx, 100, 80, now); };
    const live = (now: number) => { pictures = []; glass.Finish(ctx, 100, 80, now); };

    live(5_000);
    expect(pictures).toHaveLength(0);
    glass.Strike(5_000);
    live(5_010);
    expect(pictures.length).toBeGreaterThan(2);
    live(5_500);
    expect(pictures).toHaveLength(0);

    glass.Observe(ePowerState.Scram, 10_000);
    expect(glass.Dark).toBe(true);
    dark(10_065);
    expect(pictures).toEqual([[0, 20, 100, 40]]);
    expect(words).toHaveLength(0);
    dark(10_400);
    expect(pictures).toHaveLength(0);
    dark(10_500);
    expect(words).toEqual(['SCRAM']);
    // The reactor runs again but the plant is out: another word on the same dark glass, no second collapse.
    glass.Observe(ePowerState.Down, 20_000);
    dark(20_010);
    expect(words).toEqual(['POWER DOWN']);
    glass.Strike(20_010);
    live(20_020);
    expect(pictures).toHaveLength(0);

    glass.Observe(ePowerState.On, 30_000);
    live(30_100);
    expect(pictures).toHaveLength(1);
    expect(pictures[0][3]).toBeLessThan(80);
    live(30_600);
    expect(pictures).toHaveLength(0);

    glass.Folds = false;
    glass.Observe(ePowerState.Scram, 40_000);
    dark(40_001);
    expect(words).toEqual(['SCRAM']);
});
