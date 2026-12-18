import type { CeresSector } from '../game/ceres/CeresSector';
import { eDuty } from '../game/ceres/enums';
import { CERES } from '../game/ceres/tuning';
import type { CoursePreview, RoutePreview } from '../game/ceres/Astrogation';
import { eSide } from '../sim/ship/enums';
import type { Vec2 } from '../sim/vec';
import { worldToScreen, type Camera } from './camera';
import { AstroView } from './AstroView';
import { MISSION_COLOR } from './missionMarks';

/** Pick only the symbol or its caption. The rest of the circle is available for a manual fix. */
interface ChartPick
{
    readonly Port?: number;
    readonly Order?: number;
    readonly Bill?: number;
    readonly Fix?: Vec2;
}

/** A non-tactical plot. No encounter roster or unobserved positions enter this renderer. */
export class AstroPlot
{
    private static readonly Palette = { Home: '#b8ff6a', Crown: '#ff9476', Port: '#b3d9c4', Mark: '#ffc474' };
    private readonly _ctx: CanvasRenderingContext2D;
    private readonly _labels: { Left: number; Top: number; Width: number; Pick: ChartPick | null }[] = [];
    private readonly _symbols: { P: Vec2; Pick: ChartPick }[] = [];
    private _pixel = 0;
    public readonly View: AstroView;

    public constructor(private readonly _canvas: HTMLCanvasElement, private readonly _sector: CeresSector)
    {
        this._ctx = _canvas.getContext('2d')!;
        this.View = new AstroView(_sector.Chart);
    }

    private get Scale(): number { return this.View.Camera.kmPerPx; }
    private Screen(p: Vec2): Vec2 { return worldToScreen(this.View.Camera, p); }

    public Pick(point: Vec2): ChartPick | null
    {
        const label = this._labels.find(l => l.Pick && point.x >= l.Left && point.x <= l.Left + l.Width
            && point.y >= l.Top && point.y <= l.Top + 18);
        if (label) return label.Pick;
        let best = 11;
        let pick: ChartPick | null = null;
        for (const symbol of this._symbols)
        {
            const range = Math.hypot(symbol.P.x - point.x, symbol.P.y - point.y);
            if (range >= best) continue;
            best = range;
            pick = symbol.Pick;
        }
        return pick;
    }

    private Resize(): void
    {
        const c = this.View.Camera;
        const w = this._canvas.clientWidth;
        const h = this._canvas.clientHeight;
        const dpr = window.devicePixelRatio || 1;
        if (w === c.widthPx && h === c.heightPx && dpr === this._pixel) return;
        this._canvas.width = Math.round(w * dpr);
        this._canvas.height = Math.round(h * dpr);
        this._ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this._pixel = dpr;
        this.View.Resize(w, h);
    }

    private Line(p: Vec2, q: Vec2, color: string): void
    {
        const ctx = this._ctx;
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
        ctx.stroke();
    }

    private Circle(p: Vec2, radius: number, color: string, solid = false): void
    {
        const ctx = this._ctx;
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius, 0, 2 * Math.PI);
        if (solid)
        {
            ctx.fillStyle = color;
            ctx.fill();
        }
        else
        {
            ctx.strokeStyle = color;
            ctx.stroke();
        }
    }

    /** Keep text legible even when the three inner berths project into a handful of pixels. */
    private Caption(p: Vec2, text: string, color: string, pick: ChartPick | null = null): void
    {
        const c = this.View.Camera;
        if (p.x < 0 || p.y < 0 || p.x > c.widthPx || p.y > c.heightPx) return;
        if (pick) this._symbols.push({ P: p, Pick: pick });
        const ctx = this._ctx;
        const width = Math.ceil(ctx.measureText(text).width) + 10;
        const right = p.x <= c.widthPx / 2;
        const x = Math.round(Math.min(c.widthPx - width - 3, Math.max(3, right ? p.x + 15 : p.x - width - 15)));
        for (const offset of [-28, 12, -49, 33, -70, 54, -91, 75])
        {
            const y = Math.round(p.y + offset);
            if (y < 2 || y + 19 > c.heightPx || this._labels.some(l =>
                x < l.Left + l.Width + 3 && x + width + 3 > l.Left && Math.abs(y - l.Top) < 19)) continue;
            this._labels.push({ Left: x, Top: y, Width: width, Pick: pick });
            this.Line(p, { x: right ? x : x + width, y: y + 9 }, color + '80');
            ctx.fillStyle = '#06110bf2';
            ctx.fillRect(x, y, width, 18);
            ctx.fillStyle = color;
            ctx.fillText(text, x + 5, y + 13);
            break;
        }
    }

    private Grid(): void
    {
        const ctx = this._ctx;
        const c = this.View.Camera;
        const center = this.Screen(this._sector.Chart.Center);
        const unit = 10 ** Math.floor(Math.log10(100 * this.Scale));
        const grid = unit * (unit / this.Scale < 22 ? 5 : unit / this.Scale < 50 ? 2 : 1);
        const step = grid / this.Scale;
        ctx.fillStyle = '#040c09';
        ctx.fillRect(0, 0, c.widthPx, c.heightPx);
        ctx.lineWidth = 1;
        for (let x = center.x % step; x < c.widthPx; x += step)
        {
            const a = Math.round(x) + 0.5;
            this.Line({ x: a, y: 0 }, { x: a, y: c.heightPx }, '#12291e');
        }
        for (let y = center.y % step; y < c.heightPx; y += step)
        {
            const a = Math.round(y) + 0.5;
            this.Line({ x: 0, y: a }, { x: c.widthPx, y: a }, '#12291e');
        }
        const bar = c.heightPx - 18;
        ctx.fillStyle = '#8ab793';
        ctx.fillRect(18, bar, step, 1);
        for (const x of [18, 18 + step / 2, 18 + step]) ctx.fillRect(x, bar - 4, 1, 9);
        ctx.fillText(grid.toLocaleString('en-US') + ' km', 18, bar - 10);
    }

    private Orbits(center: Vec2, preview: CoursePreview): void
    {
        const chart = this._sector.Chart;
        const ctx = this._ctx;
        for (const orbit of chart.Orbits)
        {
            const r = orbit.Radius_km / this.Scale;
            this.Circle(center, r, '#537668');
            const port = this.Screen(chart.Map.bases[orbit.Base].pos);
            const angle = Math.atan2(port.y - center.y, port.x - center.x);
            if (preview.Port === orbit.Base && Number.isFinite(preview.Seconds))
            {
                ctx.beginPath();
                ctx.arc(center.x, center.y, r, angle, angle - orbit.Rate * preview.Seconds, true);
                ctx.strokeStyle = AstroPlot.Palette.Mark;
                ctx.stroke();
            }
            if (r < 17) continue;
            const a = angle - Math.PI / 3;
            const p = { x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) };
            for (const s of [-1, 1])
            {
                this.Line(p, { x: p.x - 6 * Math.sin(a) + 3 * s * Math.cos(a),
                    y: p.y + 6 * Math.cos(a) + 3 * s * Math.sin(a) }, '#88a293');
            }
        }
    }

    /** Both plots use the same numbered, unconfirmed course. The active track stays distinct. */
    public static DrawRoute(ctx: CanvasRenderingContext2D, camera: Camera, own: Vec2,
        points: readonly Vec2[], live = false): void
    {
        if (!points.length) return;
        const start = worldToScreen(camera, own);
        const screen = points.map(p => worldToScreen(camera, p));
        const color = live ? '#a0e088' : AstroPlot.Palette.Mark;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.setLineDash(live ? [] : [8, 5]);
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        for (const p of screen) ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = 'bold 12px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const [i, p] of screen.entries())
        {
            if (p.x < -12 || p.y < -12 || p.x > camera.widthPx + 12 || p.y > camera.heightPx + 12) continue;
            const n = String(i + 1);
            const r = live ? 4 : Math.max(9, 3 + ctx.measureText(n).width / 2);
            ctx.beginPath();
            ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
            ctx.fillStyle = '#08130d';
            ctx.fill();
            ctx.stroke();
            if (!live)
            {
                ctx.fillStyle = color;
                ctx.fillText(n, p.x, p.y + 0.5);
            }
        }
        ctx.restore();
    }

    public Draw(own: Vec2, preview: CoursePreview, time: number, plan: RoutePreview | null, active: readonly Vec2[]): void
    {
        this.Resize();
        if (!this.View.Camera.widthPx || !this.View.Camera.heightPx) return;
        const ctx = this._ctx;
        const chart = this._sector.Chart;
        const ports = chart.Map.bases;
        const center = this.Screen(chart.Center);
        const ship = this.Screen(own);
        const selected = preview.Port === null ? preview
            : plan?.Points.find(p => p.Port === preview.Port) ?? preview;
        const target = this.Screen(selected.Point);
        const duty = this._sector.Current;
        const mark = this.Screen(duty.Offer.Point);
        const ink = AstroPlot.Palette;
        this._labels.length = 0;
        this._symbols.length = 0;
        ctx.save();
        ctx.font = '12px Consolas, monospace';
        this.Grid();
        ctx.setLineDash([3, 6]);
        for (const lane of chart.Map.lanes)
        {
            this.Line(this.Screen(ports[lane.from].pos), this.Screen(ports[lane.to].pos), '#2a493b');
        }
        ctx.setLineDash([]);
        const sailings = this._sector.Sailings;
        for (const sailing of sailings)
        {
            const cross = this.Screen(sailing.Crossing);
            const line = sailing.Id === preview.Bill ? ink.Mark : '#548876';
            this.Line(this.Screen(sailing.Origin), cross, line);
            this.Line(cross, this.Screen(ports[sailing.To].pos), line);
            this.Circle(cross, 3, ink.Port);
        }
        for (const field of this._sector.Fields)
        {
            const p = this.Screen(field.center);
            const r = Math.max(4, field.radius_km / this.Scale);
            this.Circle(p, r, '#876d50');
            this.Circle({ x: p.x - 0.3 * r, y: p.y + r / 5 }, 1.5, '#c99a68', true);
            this.Circle({ x: p.x + 0.4 * r, y: p.y - r / 4 }, 1, '#c99a68', true);
        }
        this.Orbits(center, selected);
        if (duty.Duty === eDuty.Survey && duty.Offer.From)
        {
            const start = this.Screen(duty.Offer.From);
            ctx.save();
            ctx.lineCap = 'round';
            ctx.lineWidth = Math.max(2, 2 * CERES.approachRadius / this.Scale);
            this.Line(start, mark, '#20d0b81a');
            ctx.lineWidth = 1;
            ctx.setLineDash([5, 4]);
            this.Line(start, mark, MISSION_COLOR);
            ctx.restore();
        }
        this.Circle(mark, Math.max(8, duty.Offer.Radius / this.Scale), '#20d0b814', true);
        this.Circle(mark, Math.max(8, duty.Offer.Radius / this.Scale), MISSION_COLOR);
        AstroPlot.DrawRoute(ctx, this.View.Camera, own, active, true);
        const radius = Math.max(5, CERES.radius / this.Scale);
        this.Circle(center, radius, '#7e978a', true);
        this.Circle(center, radius, '#c4dfcf');
        this.Circle({ x: center.x + radius * 0.19, y: center.y + radius * 0.22 }, radius * 0.65, '#425f51', true);
        this.Caption(mark, '№' + duty.Id + '  ' + duty.Duty.toUpperCase(), MISSION_COLOR, { Order: duty.Id });
        this.Caption(center, '1 CERES', '#d7eee0');
        for (const port of ports)
        {
            const point = this.Screen(port.pos);
            const color = preview.Port === port.id ? ink.Mark : port.side === eSide.Blue ? ink.Home
                : port.side === eSide.Red ? ink.Crown : ink.Port;
            ctx.fillStyle = '#04120c';
            ctx.fillRect(point.x - 4, point.y - 4, 8, 8);
            ctx.strokeStyle = color;
            ctx.strokeRect(point.x - 4, point.y - 4, 8, 8);
            this.Caption(point, port.name.toUpperCase(), color, { Port: port.id });
        }
        for (const allied of this._sector.AlliedOrders)
        {
            const p = this.Screen(allied.Offer.Point);
            ctx.setLineDash([3, 5]);
            this.Circle(p, Math.max(6, allied.Offer.Radius / this.Scale), '#70b4db96');
            ctx.setLineDash([]);
            const name = allied.Unit?.Call ?? '№' + allied.Id;
            this.Caption(p, name + ' ' + allied.Duty.toUpperCase(), '#92c3dd', { Order: allied.Id });
        }
        for (const sailing of sailings)
        {
            this.Caption(this.Screen(sailing.Crossing), '#' + sailing.Id, sailing.Id === preview.Bill ? ink.Mark : ink.Port,
                { Bill: sailing.Id });
        }
        const reports = this._sector.Connected ? this._sector.Imperial.Fixes(time).slice(-5) : [];
        for (const report of reports)
        {
            const p = this.Screen(report.Point);
            const label = report.Lost ? 'LOST' : 'FIX';
            this.Circle(p, 5, ink.Crown);
            this.Caption(p, label + '  −' + Math.floor((time - report.Time) / 60) + 'm', ink.Crown, { Fix: report.Point });
        }
        this.Circle(ship, 7, ink.Home);
        this.Circle(ship, 2.5, ink.Home, true);
        this.Caption(ship, 'F11', ink.Home);
        if (plan) AstroPlot.DrawRoute(ctx, this.View.Camera, own, plan.Points.map(p => p.Point));
        const plotted = plan?.Points.some(p => Math.hypot(p.Point.x - selected.Point.x, p.Point.y - selected.Point.y) < this.Scale);
        const half = plotted ? 10 : 5;
        ctx.strokeStyle = ink.Mark;
        ctx.save();
        ctx.translate(target.x, target.y);
        ctx.rotate(Math.PI / 4);
        ctx.strokeRect(-half, -half, 2 * half, 2 * half);
        ctx.restore();
        if (!preview.Order && !preview.Bill && !preview.Post && (preview.Port === null || preview.Lead)) this.Caption(target, preview.Lead ? 'ETA' : 'FIX', ink.Mark);
        ctx.restore();
    }
}
