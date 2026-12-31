import type { Vec2 } from '../../vec';

/** An observed line of sight. RF may also measure Doppler, positive opening. */
export interface IBearing
{
    readonly Angle_rad: number;
    readonly Rate_rad_s: number | null;
    readonly Radial_kms?: number;
}

/** A ship or receiver direction has no Cartesian origin on board the round. */
export interface BearingAim
{
    readonly bearing: IBearing;
    /** A fresh, accepted local signal alone can carry the proximity indication. */
    readonly close?: boolean;
    readonly pos?: never;
    readonly vel?: never;
    readonly acceleration?: never;
}

export interface AimPoint
{
    readonly bearing?: never;
    pos: Vec2;
    vel: Vec2;
    /** Estimated from distinct observations of the same point. */
    acceleration?: Vec2;
}

export type Aim = AimPoint | BearingAim;
export type DatedPoint = AimPoint & { time: number };
export type DatedAim = Aim & { time: number };
