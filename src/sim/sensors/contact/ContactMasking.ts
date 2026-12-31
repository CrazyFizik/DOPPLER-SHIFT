import { wrapAngle } from '../../vec';
import { eEmitterKind, eObservationChannel } from '../enums';
import type { IObservation } from '../Observation';
import type { Contact } from './Contact';
import { CmsTuning } from '../units/CmsTuning';

/** Only the display of coincident bearing lines is shared. Each source owns its track. */
export class ContactMasking
{
    private constructor() {}

    public static IsReport(look: IObservation): boolean
    {
        return look.Detected && look.Channel === eObservationChannel.Esm && !!look.Plot && 'emitter' in look.Plot && look.Plot.emitter === eEmitterKind.Transponder;
    }

    /** Bearing ink can share a line. This never merges two histories or awards a vote. */
    public static CoverLines(contacts: readonly Contact[]): void
    {
        const lines: Contact[] = [];
        for (const contact of contacts)
        {
            // A contact that already had a position keeps its own designation
            // when depth expires. Only unresolved directions share a line.
            if (contact.UnresolvedRay) lines.push(contact);
            else contact.MaskedBy = null;
        }
        if (!lines.length) return;
        // A live bearing takes precedence. If both go quiet, keep the last
        // visible line until a new observation can separate them.
        lines.sort((a, b) => Number(a.Remembered) - Number(b.Remembered)
            || (a.Remembered ? Number(a.MaskedBy !== null) - Number(b.MaskedBy !== null) : 0)
            || a.Reference - b.Reference);
        const leaders: Contact[] = [];
        for (const line of lines)
        {
            const before = line.MaskedBy;
            const covers = (other: Contact): boolean =>
            {
                // Losing their leader cannot resolve two quiet neighbours.
                if (line.LastBearing < line.Time && other.LastBearing < line.Time) return other.Visible === line.Visible;
                // Growth of a coasting cone is no evidence that two separate lines have merged.
                if (other.Remembered && other !== before) return false;
                const margin = other === before ? CmsTuning.SeparateSigmas : CmsTuning.ErrorSigmas;
                return Math.abs(wrapAngle(line.Estimate.Bearing - other.Estimate.Bearing)) <
                    margin * (line.Estimate.ErrorBearing + other.Estimate.ErrorBearing);
            };
            const owner = leaders.find(covers);
            if (owner) line.MaskedBy = owner;
            else leaders.push(line);
        }
        // Keep the previous leader available to every ray during a handover.
        for (const leader of leaders) leader.MaskedBy = null;
    }
}
