import type { CeresChart } from '../game/ceres/CeresChart';
import { ASTRO_VIEW } from '../game/ceres/tuning';
import type { Vec2 } from '../sim/vec';
import { screenToWorld, wheelWidth, type Camera, type ZoomDirection } from './camera';

/** The strategic view is sized in kilometres across the visible chart, independent of pixel density. */
export class AstroView
{
    private readonly _camera: Camera;
    private _sectorWidth = 0;
    private _manualWidth: number | null = null;
    private _orbits = false;

    public constructor(private readonly _chart: CeresChart)
    {
        this._camera = { center: { ..._chart.Center }, widthPx: 0, heightPx: 0, kmPerPx: 0, followOffset: null };
    }

    public get Camera(): Readonly<Camera> { return this._camera; }
    public get WidthKm(): number { return Math.round(this._camera.widthPx * this._camera.kmPerPx); }
    public get CanZoomIn(): boolean { return this.WidthKm > ASTRO_VIEW.minWidth_km; }
    public get CanZoomOut(): boolean { return this.WidthKm < this._sectorWidth * ASTRO_VIEW.outerMargin; }
    public World(p: Vec2): Vec2 { return screenToWorld(this._camera, p); }

    public Resize(width: number, height: number): void
    {
        const c = this._camera;
        c.widthPx = width;
        c.heightPx = height;
        if (!width || !height) return;
        const origin = this._chart.Center;
        const fit = Math.max(...this._chart.Map.bases.flatMap(b => [
            2 * Math.abs(b.pos.x - origin.x) / Math.max(1, width - ASTRO_VIEW.padX_px),
            2 * Math.abs(b.pos.y - origin.y) / Math.max(1, height - ASTRO_VIEW.padY_px),
        ]));
        const unit = ASTRO_VIEW.sectorStep_km;
        this._sectorWidth = Math.ceil(fit * width / unit) * unit;
        this.ApplyWidth();
    }

    private ApplyWidth(): void
    {
        const c = this._camera;
        if (!c.widthPx || !c.heightPx) return;
        const span = Math.max(1, Math.min(c.widthPx, c.heightPx) - ASTRO_VIEW.orbitPad_px);
        const unit = ASTRO_VIEW.orbitStep_km;
        const orbitWidth = Math.ceil(ASTRO_VIEW.orbitSpan_km * c.widthPx / span / unit) * unit;
        const width = this._manualWidth ?? (this._orbits ? orbitWidth : this._sectorWidth);
        const limit = this._sectorWidth * ASTRO_VIEW.outerMargin;
        c.kmPerPx = Math.max(ASTRO_VIEW.minWidth_km, Math.min(limit, width)) / c.widthPx;
    }

    public Reset(orbits: boolean): void
    {
        this._camera.center = { ...this._chart.Center };
        this._orbits = orbits;
        this._manualWidth = null;
        this.ApplyWidth();
    }

    public Zoom(direction: ZoomDirection, anchor?: Vec2): void
    {
        if (!this.WidthKm || (direction === 'in' ? !this.CanZoomIn : !this.CanZoomOut)) return;
        const c = this._camera;
        const at = anchor ?? { x: c.widthPx / 2, y: c.heightPx / 2 };
        const before = this.World(at);
        this._manualWidth = anchor ? wheelWidth(this.WidthKm, direction)
            : Math.round(this.WidthKm * (direction === 'in' ? 0.5 : 2));
        this.ApplyWidth();
        this._manualWidth = this.WidthKm;
        const after = this.World(at);
        c.center = { x: c.center.x + (before.x - after.x), y: c.center.y + (before.y - after.y) };
    }

    public Pan(dx: number, dy: number): void
    {
        const c = this._camera;
        c.center = { x: c.center.x - dx * c.kmPerPx, y: c.center.y + dy * c.kmPerPx };
    }
}
