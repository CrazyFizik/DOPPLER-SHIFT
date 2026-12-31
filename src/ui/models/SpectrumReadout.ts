import type { ContactSelection } from '../../game/contactSelection';
import { spectrumPeaks, type SpectrumPeak } from '../../render/spectrum';
import { RadarBlueprints } from '../../sim/sensors/catalog/RadarBlueprints';
import { SensorSuite } from '../../sim/sensors/catalog/SensorSuite';
import { eEmitterKind, eSensorUnitKey } from '../../sim/sensors/enums';
import { equipmentCandidates } from '../../sim/ship/electromagneticSignature';
import { ePowerState } from '../../sim/ship/enums';
import type { ShipView } from '../../sim/ship/view';
import { ContactReadout } from '../ContactReadout';
import type { SpectrumHistory } from '../SpectrumHistory';

export interface ISpectrumReadout
{
    readonly peaks: readonly SpectrumPeak[];
    readonly peakSnr?: readonly number[];
    readonly message?: string;
    readonly listening: boolean;
    readonly id: string;
    /** The rows of the emitter list. */
    readonly html: string;
    readonly capturedAt?: number;
}

/** What ESM heard from the selected contact: the live spectrum with its peak hold, or one saved frame. */
export class SpectrumReadout
{
    /** The emitter list is a fixed block of rows, blank when unused, so the box never scrolls or jumps. */
    private static readonly Rows = 4;

    private constructor() {}

    public static Read(view: ShipView, selected: ContactSelection, history?: SpectrumHistory): ISpectrumReadout
    {
        const none = (message: string, listening = false, id = ''): ISpectrumReadout =>
            ({ peaks: [], message, listening, id, html: '<li></li>'.repeat(SpectrumReadout.Rows) });
        if (view.power === ePowerState.Scram || view.power === ePowerState.Down) return none('NO POWER');
        if (!history && !view.esmAvailable) return none('ESM OFFLINE');
        if (selected?.kind === 'ownTorpedo') return none('OWN DATALINK', false, `W${String(selected.number).padStart(2, '0')}`);
        const track = selected?.kind === 'track' ? view.tracks.find(candidate => candidate.number === selected.number) : undefined;
        if (!track) return none('SELECT A CONTACT');
        const id = `T${String(track.number).padStart(2, '0')}`;
        const saved = history?.Best(selected?.reference ?? track.reference);
        if (history && (!saved || track.unresolvedBearing || selected?.reference !== undefined && selected.reference !== track.reference))
            return none('NO SAVED SPECTRUM', false, id);
        if (selected?.reference !== undefined && selected.reference !== track.reference) return none('SELECT A CONTACT');
        const peaks = saved?.Peaks ?? spectrumPeaks(track.emitters, view.time);
        const peakSnr = !saved && !track.unresolvedBearing ? track.peakSnr : undefined;
        if (peaks.length === 0 && !peakSnr) return none('NO EMISSIONS HEARD', true, id);
        // More emitters than rows: the live ones first, then the loudest. Listed lowest frequency first.
        const listed = [...peaks].sort((a, b) => Number(b.live) - Number(a.live) || b.level_dB - a.level_dB)
            .slice(0, SpectrumReadout.Rows).sort((a, b) => a.carrier_GHz - b.carrier_GHz);
        const html = listed.map(peak => SpectrumReadout.Row(peak, saved !== undefined)).join('') + '<li></li>'.repeat(SpectrumReadout.Rows - listed.length);
        return { peaks, peakSnr, listening: true, id, html, capturedAt: saved?.Time };
    }

    private static Row(peak: SpectrumPeak, saved: boolean): string
    {
        const escape = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
        const cells = [peak.band || '—', SpectrumReadout.Frequency(peak.carrier_GHz), peak.tag, `${Math.round(peak.level_dB)} DB`,
            saved ? 'HIST' : peak.live ? 'LIVE' : ContactReadout.Duration(peak.age)];
        const hint = SpectrumReadout.Hint(peak);
        const title = hint ? ` title="${escape(hint).replaceAll('"', '&quot;')}"` : '';
        return `<li${peak.live ? '' : ' class="stale"'}${title}>${cells.map(cell => `<span>${escape(cell)}</span>`).join('')}</li>`;
    }

    private static Frequency(ghz: number): string
    {
        return ghz < 1 ? `${(ghz * 1000).toFixed(1)} MHZ` : `${ghz.toFixed(ghz < 10 ? 3 : 2)} GHZ`;
    }

    /** Channel-compatible equipment can be ambiguous even at high signal strength. */
    private static Hint(peak: SpectrumPeak): string
    {
        if (peak.kind !== eEmitterKind.Equipment) return '';
        const labels = equipmentCandidates(peak.carrier_GHz).map(({ slot, model }) =>
        {
            if (slot === 'radar' && Object.hasOwn(RadarBlueprints.Search, model)) return RadarBlueprints.Search[model as keyof typeof RadarBlueprints.Search].name;
            if (slot === 'fireControl' && Object.hasOwn(RadarBlueprints.FireControl, model)) return RadarBlueprints.FireControl[model as keyof typeof RadarBlueprints.FireControl].name;
            const unit = SensorSuite.Models[model];
            if (unit?.role === slot && (slot === eSensorUnitKey.Esm || slot === eSensorUnitKey.Pcl)) return unit.model;
            const label = model.startsWith(slot) ? model : slot + ' ' + model;
            return label.replace(/([a-z])([A-Z0-9])/g, '$1 $2').toUpperCase();
        });
        return labels.length ? 'POSSIBLE ' + labels.join(' / ') : '';
    }
}
