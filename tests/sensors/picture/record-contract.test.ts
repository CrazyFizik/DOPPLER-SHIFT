import { expectTypeOf, test } from 'vitest';
import type { Track } from '../../../src/sim/sensors/picture/Track';
import type { BridgeContact, ContactRecord } from '../../../src/sim/sensors/picture/ContactRecord';
import type { Contact } from '../../../src/sim/sensors/picture/Contact';
import type { foldEcho, foldInfrared, foldIntercept } from '../../../src/sim/sensors/trackAttributes';

// The production build type-checks these boundaries. Each view borrows the same row.
test('a source estimate cannot renumber a track or revise its identification', () =>
{
    type Estimate = Parameters<Contact['Describe']>[0];
    type Lifetime = 'number' | 'reference' | 'createdAt';
    expectTypeOf<Extract<keyof Estimate, Lifetime | 'identity' | 'calls' | 'posterior' | 'emitters'>>().toEqualTypeOf<never>();
    expectTypeOf<Pick<Track['Record'], Lifetime>>().toEqualTypeOf<Pick<ContactRecord, Lifetime>>();
});

test('receiver evidence cannot move an estimate or read the referee key', () =>
{
    type Fields = keyof Parameters<typeof foldEcho>[0] | keyof Parameters<typeof foldInfrared>[0] | keyof Parameters<typeof foldIntercept>[0];
    expectTypeOf<Extract<Fields, 'key' | 'number' | 'pos' | 'vel' | 'identity' | 'posterior'>>().toEqualTypeOf<never>();
});

test('private observations and bookkeeping stay out of the station view', () =>
{
    type Private = 'key' | 'calls' | 'posterior' | 'heardSpectrum' | 'velocityProjection' | 'radialObservations';
    expectTypeOf<Exclude<keyof ContactRecord, keyof BridgeContact>>().toEqualTypeOf<Private>();
    expectTypeOf<BridgeContact['sources']>().toEqualTypeOf<Readonly<ContactRecord['sources']>>();
});
