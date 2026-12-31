import type { Vec2 } from './vec';

/** Shared physical observations only. Commands, crew and damage consequences belong to the owner. */
export interface IVessel
{
    readonly id: number;
    readonly Sections: readonly ISectionIntegrity[];
    CaptureMotion(): VesselMotion;
}

export interface ISectionIntegrity
{
    readonly Maximum: number;
    readonly Integrity: number;
}

export interface VesselMotion
{
    readonly pos: Readonly<Vec2>;
    readonly vel: Readonly<Vec2>;
}
