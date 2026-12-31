import { TorpedoComponent } from './TorpedoComponent';
import { eTorpedoComponent } from '../enums';
import type { GuidanceUpdate, RoundRequest } from '../guidance/GuidanceMessages';

/** Match the assignment and the fitted channel before advancing the reception clock. */
export class GuidanceLink extends TorpedoComponent
{
    private readonly _command: boolean;
    private _receivedAt: number | null;

    public constructor(receivedAt: number | null, command: boolean)
    {
        super(eTorpedoComponent.Link);
        this._command = command;
        this._receivedAt = receivedAt;
    }

    public get ReceivedAt(): number | null { return this._receivedAt; }

    public Receive(round: RoundRequest, packet: GuidanceUpdate | null, time: number): GuidanceUpdate | null
    {
        if (this.Failed || !packet || packet.ownerId !== round.ownerId || packet.roundId !== round.id
            || packet.trackNumber !== round.trackNumber || packet.trackReference !== round.trackReference
            || packet.time !== time || packet.observedAt > time
            || !this.ValidEvidence(packet) || !Number.isFinite(packet.observedAt) || this._receivedAt !== null && packet.time <= this._receivedAt)
            return null;
        this._receivedAt = time;
        return packet;
    }

    private ValidEvidence(packet: GuidanceUpdate): boolean
    {
        if (packet.angle !== undefined)
            return !this._command && Number.isFinite(packet.angle)
                && !('pos' in packet || 'vel' in packet || 'rangedAt' in packet || 'rangeHeld' in packet);
        return this._command && typeof packet.rangeHeld === 'boolean' && (!packet.rangeHeld || packet.rangedAt !== null)
            && (packet.rangedAt === null || Number.isFinite(packet.rangedAt) && packet.rangedAt <= packet.observedAt)
            && Number.isFinite(packet.pos?.x) && Number.isFinite(packet.pos?.y)
            && Number.isFinite(packet.vel?.x) && Number.isFinite(packet.vel?.y);
    }
}
