import type { SectorRun } from '../game/sector';
import { eMissionStatus } from '../game/enums';
import { eCrewStatus } from '../sim/ship/enums';

function clock(seconds: number): string {
  const whole = Math.floor(seconds);
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

/** The loss screen: the run's numbers and NEW RUN [N], which starts a fresh sector. */
export function createRunOverlay(root: HTMLElement, newRun: () => void) {
  const panel = document.createElement('section');
  panel.id = 'run-over';
  panel.setAttribute('role', 'alertdialog');
  panel.setAttribute('aria-labelledby', 'run-over-title');
  panel.hidden = true;
  panel.innerHTML = `
    <h2 id="run-over-title">BUREVESTNIK LOST</h2>
    <dl class="run-stats">
      <div><dt>SURVIVED</dt><dd data-stat="time"></dd></div>
      <div><dt>CREW</dt><dd data-stat="crew"></dd></div>
      <div><dt>SCORE</dt><dd data-stat="score"></dd></div>
      <div><dt>KILLS</dt><dd data-stat="kills"></dd></div>
      <div><dt>TASKS DONE</dt><dd data-stat="tasks"></dd></div>
      <div><dt>SEED</dt><dd data-stat="seed"></dd></div>
    </dl>
    <button type="button" id="run-new">NEW RUN [N]</button>`;
  root.append(panel);
  panel.querySelector('#run-new')!.addEventListener('click', newRun);
  window.addEventListener('keydown', event => {
    if (panel.hidden || event.defaultPrevented || event.isComposing || event.repeat) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.code !== 'KeyN' && event.key !== 'n' && event.key !== 'N') return;
    // The bridge also binds N to MTI. Only the loss screen owns this press.
    event.preventDefault();
    newRun();
  });
  let shown = false;
  return (run: SectorRun): void => {
    if (!run.over || shown) return;
    shown = true;
    const set = (stat: string, text: string) => { panel.querySelector(`[data-stat="${stat}"]`)!.textContent = text; };
    set('time', clock(run.survived_s));
    const { crew, blueprint } = run.duel.player;
    set('crew', crew.status === eCrewStatus.Evacuated ? `${blueprint.payload.crew} EVACUATED`
      : crew.status === eCrewStatus.Dead ? 'ALL HANDS LOST' : 'STATUS UNKNOWN');
    set('score', String(run.score));
    set('kills', String(run.kills));
    set('tasks', String(run.ceres?.Completed ?? run.missions.filter(mission => mission.status === eMissionStatus.Done).length));
    set('seed', String(run.seed));
    panel.hidden = false;
    panel.querySelector<HTMLButtonElement>('#run-new')!.focus();
  };
}
