import { expectTypeOf, test } from 'vitest';
import type { BridgeContact, ContactRecord } from '../../../src/sim/sensors/picture/ContactRecord';
import type { ContactPublisher } from '../../../src/sim/sensors/contact/ContactPublisher';
import { IdentityFeatures } from '../../../src/sim/sensors/identity/IdentityFeatures';

// The production build type-checks these boundaries. Each view borrows the same row.
test('a publisher cannot renumber its record or give it another birthday', () =>
{
    type Lifetime = 'number' | 'reference' | 'createdAt';
    expectTypeOf<Pick<ContactPublisher['Record'], Lifetime>>().toEqualTypeOf<Pick<ContactRecord, Lifetime>>();
});

test('receiver evidence cannot move an estimate or read the referee key', () =>
{
    type Fields = keyof Parameters<typeof IdentityFeatures.FoldEcho>[0] | keyof Parameters<typeof IdentityFeatures.FoldInfrared>[0] | keyof Parameters<typeof IdentityFeatures.FoldIntercept>[0];
    expectTypeOf<Extract<Fields, 'key' | 'number' | 'pos' | 'vel' | 'identity' | 'posterior'>>().toEqualTypeOf<never>();
});

test('private observations and bookkeeping stay out of the station view', () =>
{
    type Private = 'key' | 'calls' | 'posterior' | 'heardSpectrum' | 'heardChance' | 'velocityProjection' | 'radialObservations';
    expectTypeOf<Exclude<keyof ContactRecord, keyof BridgeContact>>().toEqualTypeOf<Private>();
    expectTypeOf<BridgeContact['sources']>().toEqualTypeOf<Readonly<ContactRecord['sources']>>();
});
