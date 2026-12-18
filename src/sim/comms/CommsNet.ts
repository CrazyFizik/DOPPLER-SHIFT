import { shadowed, type SpaceObject } from '../environment';
import type { SpaceShip } from '../ship/spaceShip';

/**
 * The air between terminals: each report sent this tick reaches every
 * terminal on the sender's net whose receiver it reaches within the link budget, and each SOS call
 * every terminal it reaches. A large body on the path shadows the link. There is no relay, and light time across the sector (a tenth of a
 * second) is inside one tick.
 */
export class CommsNet
{
    public static Exchange(ships: readonly SpaceShip[], bodies: readonly SpaceObject[] = []): void
    {
        for (const sender of ships)
        {
            const terminal = sender.units.avionics.comms;
            const report = terminal.Outgoing;
            if (report === null || sender.weapons.destroyed) continue;
            for (const receiver of ships)
            {
                if (receiver === sender || receiver.weapons.destroyed) continue;
                const distance_km = Math.hypot(receiver.helm.s.pos.x - sender.helm.s.pos.x, receiver.helm.s.pos.y - sender.helm.s.pos.y);
                if (terminal.Reaches(receiver.units.avionics.comms, distance_km) && !shadowed(bodies, sender.helm.s.pos, receiver.helm.s.pos))
                {
                    receiver.units.avionics.comms.Receive(report);
                }
            }
        }
        // SOS calls are open: every terminal guards the distress channel, whatever its net.
        for (const caller of ships)
        {
            const call = caller.beacon.Outgoing;
            if (call === null || caller.weapons.destroyed) continue;
            for (const receiver of ships)
            {
                if (receiver === caller || receiver.weapons.destroyed) continue;
                const distance_km = Math.hypot(receiver.helm.s.pos.x - caller.helm.s.pos.x, receiver.helm.s.pos.y - caller.helm.s.pos.y);
                if (caller.beacon.Reaches(receiver.units.avionics.comms, distance_km) && !shadowed(bodies, caller.helm.s.pos, receiver.helm.s.pos))
                {
                    receiver.units.avionics.comms.ReceiveDistress(call);
                }
            }
        }
    }
}
