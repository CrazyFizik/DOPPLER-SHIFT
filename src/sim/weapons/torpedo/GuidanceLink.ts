import { TorpedoComponent } from './TorpedoComponent';
import { eTorpedoComponent } from '../enums';
import type { GuidanceUpdate, RoundRequest } from '../guidance/GuidanceMessages';

/** CMD receiver. Only a valid point for this round can advance the reception clock. */
export class GuidanceLink extends TorpedoComponent
{
    private _receivedAt: number | null;

    public constructor(receivedAt: number | null)
    {
        super(eTorpedoComponent.Link);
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
        return !('angle' in packet) && typeof packet.rangeHeld === 'boolean' && (!packet.rangeHeld || packet.rangedAt !== null)
            && (packet.rangedAt === null || Number.isFinite(packet.rangedAt) && packet.rangedAt <= packet.observedAt)
            && Number.isFinite(packet.pos?.x) && Number.isFinite(packet.pos?.y)
            && Number.isFinite(packet.vel?.x) && Number.isFinite(packet.vel?.y);
    }
}
