import type { FlightComparisonResult } from './flightComparison';
import type { ComparisonState } from './routeComparison';
import { pilotLabel, PILOT_KINDS } from '../sim/flight/installed';
import { SIM_DT } from '../sim/clock';
import { eFlightModelId, type ePilotKind } from '../sim/flight/enums';

/** Four significant digits, including small errors that would otherwise display as zero. */
const reading = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4, useGrouping: false });

function errorReading(value: number): string {
  if (value > 0 && value < 0.001) {
    return value.toExponential(2);
  }
  return reading.format(value);
}

function status(result: FlightComparisonResult): string {
  switch (result.status) {
    case 'arrived': return 'ARRIVED';
    case 'dry': return 'DRY · WP' + result.leg;
    case 'noPlan': return 'NO PLAN · WP' + result.leg;
    case 'limit': return 'REPLAY LIMIT';
  }
}

export class ComparisonReadout {
  private previous: ComparisonState | undefined;
  private model?: eFlightModelId;

  constructor(
    private readonly button: HTMLButtonElement,
    private readonly label: HTMLElement,
    private readonly summary: HTMLElement,
    private readonly table: HTMLTableElement,
  ) {}

  private setColumns(model: eFlightModelId, pilots: readonly ePilotKind[]): void {
    if (this.model === model) return;
    this.model = model;
    for (const row of this.table.rows) {
      while (row.cells.length > 1) row.deleteCell(1);
    }
    const heading = this.table.tHead!.rows[0];
    const measures = this.table.tBodies[0].rows;
    for (const pilot of pilots) {
      const name = document.createElement('th');
      name.scope = 'col';
      name.textContent = pilotLabel(model, pilot);
      heading.append(name);
      for (const row of measures) {
        row.insertCell().dataset.pilot = pilot;
      }
    }
    const hasVerniers = model === eFlightModelId.M7 || model === eFlightModelId.M8;
    for (const row of this.table.querySelectorAll<HTMLTableRowElement>('[data-fuel]')) {
      row.hidden = !hasVerniers;
    }
  }

  update(state: ComparisonState): void {
    if (state === this.previous) {
      return;
    }
    this.previous = state;
    this.button.disabled = !state.route;
    this.label.textContent = 'COMPARE PILOTS';
    this.summary.textContent = '';
    if (!state.route) {
      this.button.title = 'Plot a waypoint to compare the pilots';
      return;
    }
    const route = state.route;
    this.setColumns(route.model, PILOT_KINDS);
    const time = (route.startTick * SIM_DT).toFixed(2);
    this.summary.textContent = 'Start T+ ' + time + ' s · ' + route.goals.length + ' WPT';
    this.button.title = 'Replay the plotted route from its captured fuel and motion';
    let pending = 'FLYING';
    if (state.phase === 'ready') {
      pending = 'READY';
    } else if (state.phase === 'failed') {
      this.summary.textContent = 'Replay failed';
      this.label.textContent = 'RETRY COMPARISON';
      pending = '—';
    } else if (state.phase === 'running') {
      this.label.textContent = 'CANCEL COMPARISON';
      this.button.title = 'Cancel the replay';
    } else {
      this.label.textContent = 'RERUN COMPARISON';
    }
    for (const pilot of PILOT_KINDS) {
      this.column(pilot, state.results[pilot], pending);
    }
  }

  private column(pilot: ePilotKind, result: FlightComparisonResult | undefined, pending: string): void {
    const cells = this.table.querySelectorAll<HTMLTableCellElement>('[data-pilot="' + pilot + '"]');
    for (const cell of cells) {
      cell.textContent = '—';
    }
    if (!result) {
      cells[0].classList.remove('warn');
      cells[0].textContent = pending;
      return;
    }
    cells[0].classList.toggle('warn', result.status !== 'arrived');
    cells[0].textContent = status(result);
    cells[1].textContent = result.elapsedSeconds.toFixed(2);
    cells[2].textContent = reading.format(result.deltaV * 1000);
    if (result.status === 'arrived') {
      cells[3].textContent = errorReading(result.positionError * 1000);
      cells[4].textContent = errorReading(result.velocityError * 1000);
    }
    if (result.fuelUsed) {
      cells[5].textContent = reading.format(result.fuelUsed.total);
      cells[6].textContent = reading.format(result.fuelUsed.main);
      cells[7].textContent = reading.format(result.fuelUsed.rcsTranslation);
      cells[8].textContent = reading.format(result.fuelUsed.rcsRotation);
    }
  }
}
