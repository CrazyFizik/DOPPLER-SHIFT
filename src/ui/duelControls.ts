import type { CombatFeedbackEntry } from '../game/combatFeedback';
import type { DuelStatus } from '../game/hunterDuel';
import type { Mission, SectorRun } from '../game/sector';

const phases: Record<DuelStatus, { label: string; detail: string }> = {
  active: { label: 'ON THE HUNT', detail: 'Burevestnik of the Imperial Fleet raids the Royal Fleet. Hunting zones are on COMM and marked on the plot; Royal searchers, convoys and, as the kills mount, destroyer divisions and battle groups follow. Fire on civilians and the fleet fines you.' },
  resolving: { label: 'AWAITING IMPACT', detail: 'Torpedoes already in flight could still change the outcome for Burevestnik or F72.' },
  victory: { label: 'HUNTER: VICTORY', detail: 'F72 was destroyed. Burevestnik survived.' },
  defeat: { label: 'BUREVESTNIK LOST', detail: 'Burevestnik was destroyed.' },
  'mutual-loss': { label: 'BUREVESTNIK LOST', detail: 'Burevestnik and F72 were both destroyed.' },
  disarmed: { label: 'HUNTER: DRAW', detail: 'Burevestnik and F72 survived the engagement.' },
};

const signals = {
  launch: { label: 'LAUNCH', priority: 0 },
  hit: { label: 'TARGET HIT', priority: 3 },
  damage: { label: 'BUREVESTNIK HIT', priority: 3 },
  intercepted: { label: 'OWN TORPEDO INTERCEPTED', priority: 2 },
  defence: { label: 'PDS INTERCEPT', priority: 2 },
  miss: { label: 'MISS', priority: 2 },
  expired: { label: 'EXPIRED', priority: 2 },
  'lock-warning': { label: 'RADAR LOCK', priority: 1 },
  'seeker-warning': { label: 'SEEKER WARNING', priority: 1 },
} satisfies Record<CombatFeedbackEntry['kind'], { label: string; priority: number }>;

/** Hold a report in real time, even if several minutes of ship time pass between glances. */
export function createBridgeReport() {
  let lastId = -1;
  let shownAt = 0;
  let shown: CombatFeedbackEntry | undefined;
  let pending: CombatFeedbackEntry | undefined;
  return (entries: readonly CombatFeedbackEntry[], now: number): CombatFeedbackEntry | undefined => {
    const last = entries.at(-1);
    if (last && last.id > lastId) {
      for (const entry of entries) {
        if (entry.id <= lastId) continue;
        if (entry.kind === 'launch' || entry.kind === 'lock-warning' || entry.kind === 'seeker-warning') continue;
        if (!pending || signals[entry.kind].priority >= signals[pending.kind].priority) pending = entry;
      }
      lastId = last.id;
    }
    if (pending) {
      const wait = shown && signals[pending.kind].priority > signals[shown.kind].priority ? 900 : 4000;
      if (!shown || now - shownAt >= wait) {
        shown = pending;
        shownAt = now;
        pending = undefined;
      }
    }
    return shown;
  };
}

function shipTime(seconds: number): string {
  const whole = Math.floor(seconds);
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

export function createDuelControls(topbar: HTMLElement, communication: HTMLElement) {
  communication.innerHTML = `
    <div class="console">
      <div class="rail rail-left">
        <section class="instrument" id="hunter-mission" aria-labelledby="hunter-orders">
          <h2 class="section" id="hunter-orders">SECTOR RUN <strong id="hunter-phase" aria-live="polite"></strong></h2>
          <dl class="run-stats">
            <div><dt>SCORE</dt><dd id="run-score">0</dd></div>
            <div><dt>SURVIVED</dt><dd id="run-time">00:00:00</dd></div>
            <div><dt>KILLS</dt><dd id="run-kills">0</dd></div>
            <div><dt>ANCHORAGE</dt><dd id="run-dock">AWAY</dd></div>
          </dl>
        </section>
        <section class="instrument" aria-labelledby="standing-orders">
          <h2 class="section" id="standing-orders">STANDING ORDERS</h2>
          <p>Survive as long as you can. Hostile raiders keep arriving, more often as the run goes on.</p>
          <p>Hold fire on civilian and unidentified contacts: check the IFF pennant before FIRE [SPACE].</p>
          <p>Hold slow inside 500 km of Arrival Anchorage to restock.</p>
          <p id="hunter-detail"></p>
        </section>
      </div>
      <div class="console-main">
        <section class="instrument" aria-labelledby="task-title">
          <h2 class="section" id="task-title">TASKS</h2>
          <ol class="task-board" id="task-board" aria-label="Open tasks"></ol>
        </section>
        <section class="instrument" id="hunter-combat-log" aria-labelledby="combat-log-title">
          <header id="combat-log-controls"><h2 class="section" id="combat-log-title">COMBAT LOG</h2>
            <button type="button" id="combat-sound" aria-pressed="true">Hit sounds</button></header>
          <p id="combat-log-result" hidden></p>
          <p id="combat-log-empty">No combat reports yet.</p>
          <ol id="combat-log" aria-label="Combat reports, newest first"></ol>
        </section>
      </div>
      <div class="rail rail-right">
        <section class="instrument" aria-labelledby="bulletin-title">
          <h2 class="section" id="bulletin-title">SECTOR BULLETINS</h2>
          <ol class="task-bulletins" id="task-bulletins" aria-label="Sector bulletins, newest first"></ol>
        </section>
      </div>
    </div>`;
  const bar = communication.querySelector<HTMLElement>('#hunter-mission')!;
  const phaseLabel = bar.querySelector<HTMLElement>('#hunter-phase')!;
  const phaseDetail = communication.querySelector<HTMLElement>('#hunter-detail')!;
  const alert = topbar.querySelector<HTMLElement>('#hud-hit')!;
  const tab = document.getElementById('tab-communication')!;
  const log = communication.querySelector<HTMLOListElement>('#combat-log')!;
  const empty = communication.querySelector<HTMLElement>('#combat-log-empty')!;
  const finalReport = communication.querySelector<HTMLElement>('#combat-log-result')!;
  const report = createBridgeReport();
  let lastLogId = -1;
  let displayedId = -1;
  let phase: DuelStatus | undefined;
  let alertUntil = 0;
  let unread = true;

  const board = communication.querySelector<HTMLOListElement>('#task-board')!;
  const bulletins = communication.querySelector<HTMLOListElement>('#task-bulletins')!;
  const score = communication.querySelector<HTMLElement>('#run-score')!;
  const survived = communication.querySelector<HTMLElement>('#run-time')!;
  const kills = communication.querySelector<HTMLElement>('#run-kills')!;
  const dock = communication.querySelector<HTMLElement>('#run-dock')!;
  let boardKey = '';
  let lastBulletin: SectorRun['bulletins'][number] | undefined | null = null;

  function taskItem(mission: Mission, time: number): HTMLLIElement {
    const item = document.createElement('li');
    item.dataset.kind = mission.kind;
    item.dataset.status = mission.status;
    const head = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = mission.title;
    const reward = document.createElement('span');
    reward.className = 'task-reward';
    reward.textContent = `+${mission.reward}`;
    head.append(title, reward);
    const detail = document.createElement('p');
    detail.textContent = mission.detail;
    item.append(head, detail);
    const notes: string[] = [];
    if (mission.kind === 'patrol' && mission.held_s !== undefined) notes.push(`held ${Math.floor(mission.held_s / 60)} min`);
    if (mission.deadline_s !== undefined) notes.push(`${Math.max(0, Math.ceil((mission.deadline_s - time) / 60))} min left`);
    if (notes.length > 0) {
      const note = document.createElement('span');
      note.className = 'task-note';
      note.textContent = notes.join(' · ');
      item.append(note);
    }
    return item;
  }

  function updateRun(run: SectorRun, time: number): void {
    score.textContent = String(run.score);
    survived.textContent = shipTime(run.survived_s);
    kills.textContent = String(run.kills);
    dock.textContent = run.docked ? 'RESTOCKING' : 'AWAY';
    const open = run.missions.filter(mission => mission.status === 'open');
    const key = open.map(mission => `${mission.id}:${Math.floor((mission.held_s ?? 0) / 60)}:${mission.deadline_s === undefined ? '' : Math.ceil((mission.deadline_s - time) / 60)}`).join('|');
    if (key !== boardKey) {
      boardKey = key;
      board.replaceChildren(...open.map(mission => taskItem(mission, time)));
      if (open.length === 0) {
        const idle = document.createElement('li');
        idle.textContent = 'No open tasks. Stand by for orders.';
        board.append(idle);
      }
    }
    if (run.bulletins.at(-1) !== lastBulletin) {
      const fresh = lastBulletin !== null;
      lastBulletin = run.bulletins.at(-1);
      bulletins.replaceChildren(...[...run.bulletins].reverse().slice(0, 12).map(entry => {
        const item = document.createElement('li');
        const stamp = document.createElement('span');
        stamp.className = 'report-time';
        stamp.textContent = shipTime(entry.time);
        const text = document.createElement('span');
        text.textContent = entry.text;
        item.append(stamp, text);
        return item;
      }));
      if (fresh && tab.getAttribute('aria-selected') !== 'true') {
        unread = true;
        tab.setAttribute('data-unread', '');
        tab.setAttribute('aria-label', 'Communications, new bulletin');
        tab.title = 'New bulletin';
      }
    }
  }

  function update(status: DuelStatus, entries: readonly CombatFeedbackEntry[], now: number, run?: SectorRun, time = 0): void {
    if (run) updateRun(run, time);
    if (unread && tab.getAttribute('aria-selected') === 'true') {
      unread = false;
      tab.removeAttribute('data-unread');
      tab.setAttribute('aria-label', 'Communications');
      tab.removeAttribute('title');
    }
    if (status !== phase) {
      phase = status;
      phaseLabel.textContent = phases[status].label;
      phaseDetail.textContent = phases[status].detail;
      bar.dataset.phase = status;
      if (status !== 'active' && status !== 'resolving') {
        finalReport.hidden = false;
        finalReport.textContent = `${phases[status].label} · ${phases[status].detail}`;
      }
    }
    const last = entries.at(-1);
    if (last && last.id > lastLogId) {
      for (const entry of entries) {
        if (entry.id <= lastLogId) continue;
        const item = document.createElement('li');
        item.dataset.kind = entry.kind;
        const stamp = document.createElement('span');
        stamp.className = 'report-time';
        stamp.textContent = shipTime(entry.time);
        const text = document.createElement('span');
        text.textContent = entry.text;
        const label = document.createElement('strong');
        label.textContent = signals[entry.kind].label;
        item.append(stamp, label, text);
        log.prepend(item);
      }
      while (log.childElementCount > entries.length) log.lastElementChild!.remove();
      empty.hidden = true;
      lastLogId = last.id;
    }
    const current = report(entries, now);
    if (current && current.id !== displayedId) {
      displayedId = current.id;
      alert.hidden = false;
      alert.dataset.kind = current.kind;
      const weapon = current.weapon === undefined ? '' : `W${String(current.weapon).padStart(2, '0')} · `;
      alert.textContent = weapon + (current.kind === 'intercepted' ? 'INTERCEPTED' : signals[current.kind].label);
      alert.title = current.text;
      alertUntil = now + 6000;
    }
    if (!alert.hidden && now >= alertUntil) alert.hidden = true;
  }
  update('active', [], 0);
  return update;
}
