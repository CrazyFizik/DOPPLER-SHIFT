import type { CombatFeedbackEntry } from '../game/combatFeedback';

import { nearBase, netReport, radioTimers, type Letter, type Mission, type SectorRun } from '../game/sector';
import { eDuelStatus, eServiceKind, eMissionStatus, eMissionKind, eRadioCall } from '../game/enums';
import { eCrewStatus } from '../sim/ship/enums';

/** What COMM asks of Fleet Command: a tender, a call on the fleet net, or an SOS on the open channel. */
export interface CommRequests {
  request(kind: eServiceKind): void;
  report(call: eRadioCall): void;
  /** The track selected on the bridge, for CONTACT and LOST. */
  selectedTrack(): number | null;
  sos(): void;
}

/** COMM REPORTS: the calls AI captains make to their commander, each with its key's tip. */
const REPORT_KEYS: readonly (readonly [eRadioCall, string, string])[] = [
  [eRadioCall.Contact, 'CONTACT', 'Report the position of the selected contact to Fleet Command.'],
  [eRadioCall.Lost, 'LOST', 'Report the selected contact lost at its last position.'],
  [eRadioCall.Complete, 'COMPLETE', 'Report the ordered recon or attack done: nothing found there.'],
  [eRadioCall.Damage, 'DAMAGE', 'Report hull damage.'],
  [eRadioCall.Winchester, 'WINCHESTER', 'Report no torpedoes left aboard.'],
  [eRadioCall.Ready, 'READY', 'Report ready for tasking: ask Fleet Command for an order.'],
];

const phases: Record<eDuelStatus, { label: string; detail: string }> = {
  [eDuelStatus.Active]: { label: 'ON THE HUNT', detail: 'Burevestnik of the Imperial Fleet raids the Royal Fleet. Hunting zones are on COMM and marked on the plot; Royal patrols search for you and call for reinforcements. Fire on civilians and the fleet fines you.' },
  [eDuelStatus.Resolving]: { label: 'AWAITING IMPACT', detail: 'Torpedoes already in flight could still change the outcome for Burevestnik or F72.' },
  [eDuelStatus.Victory]: { label: 'HUNTER: VICTORY', detail: 'F72 was destroyed. Burevestnik survived.' },
  [eDuelStatus.Defeat]: { label: 'BUREVESTNIK LOST', detail: 'Burevestnik was destroyed.' },
  [eDuelStatus.MutualLoss]: { label: 'BUREVESTNIK LOST', detail: 'Burevestnik and F72 were both destroyed.' },
  [eDuelStatus.Disarmed]: { label: 'HUNTER: DRAW', detail: 'Burevestnik and F72 survived the engagement.' },
};

/** Which report holds the alert banner when several arrive together: the higher wins. */
const priority = {
  launch: 0, hit: 3, damage: 3, casualty: 3, intercepted: 2, defence: 2, miss: 2, expired: 2, collateral: 3,
  'lock-warning': 1, 'launch-warning': 1, blast: 2, 'seeker-warning': 1, power: 3, contact: 0, air: 3, loss: 4,
  'crew-evacuation-started': 4, 'crew-evacuated': 5, 'crew-dead': 5,
} satisfies Record<CombatFeedbackEntry['kind'], number>;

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
        if (entry.kind === 'launch' || entry.kind === 'contact' || entry.kind === 'lock-warning' || entry.kind === 'launch-warning' || entry.kind === 'seeker-warning') continue;
        if (!pending || priority[entry.kind] >= priority[pending.kind]) pending = entry;
      }
      lastId = last.id;
    }
    if (pending) {
      const wait = shown && priority[pending.kind] > priority[shown.kind] ? 900 : 4000;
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

export function createDuelControls(topbar: HTMLElement, communication: HTMLElement, requests?: CommRequests) {
  // COMM is the ship's radio room and mailbox: orders arrive as messages to read (the briefing
  // first, then each task, open or closed), the run's tally sits beside them, and the radio
  // traffic and combat log run small at the side.
  communication.innerHTML = `
    <div class="console comm-console">
      <div class="rail rail-left">
        <section class="instrument" id="hunter-mission" aria-labelledby="hunter-orders">
          <h2 class="section" id="hunter-orders">SECTOR RUN <strong id="hunter-phase" aria-live="polite"></strong></h2>
          <dl class="run-stats">
            <div><dt>SCORE</dt><dd id="run-score">0</dd></div>
            <div><dt>SURVIVED</dt><dd id="run-time">00:00:00</dd></div>
            <div><dt>KILLS</dt><dd id="run-kills">0</dd></div>
            <div><dt>TASKS</dt><dd id="run-tasks">0 / 0</dd></div>
            <div><dt>NEW KHIVA</dt><dd id="run-dock">AWAY</dd></div>
            <div><dt>SEED</dt><dd id="run-seed">0</dd></div>
          </dl>
          <p id="hunter-detail" hidden></p>
        </section>
        <section class="instrument comm-inbox-box" aria-labelledby="fleet-title">
          <h2 class="section" id="fleet-title">FLEET COMMAND</h2>
          <h3 class="comm-sub" id="request-title">REQUESTS</h3>
          <div class="comm-requests" aria-labelledby="request-title">
            <button type="button" id="comm-supply" title="Ask for a supply tender: torpedoes, decoys, PDS rounds and propellant. It meets you on the way to the anchorage; the farther out, the longer the wait.">SUPPLY</button>
            <button type="button" id="comm-repair" title="Ask for a repair tender: hull and every system restored. It takes longer than a supply run.">REPAIR</button>
          </div>
          <h3 class="comm-sub" id="report-title">REPORTS</h3>
          <div class="comm-requests comm-reports" aria-labelledby="report-title">
            ${REPORT_KEYS.map(([call, label, tip]) => `<button type="button" data-call="${call}" title="${tip}">${label}</button>`).join('')}
          </div>
          <h3 class="comm-sub" id="inbox-title">ORDERS <span id="comm-unread"></span></h3>
          <ol class="comm-inbox" id="comm-inbox" aria-labelledby="inbox-title"></ol>
        </section>
        <section class="instrument comm-distress" aria-labelledby="distress-title">
          <h2 class="section" id="distress-title">DISTRESS</h2>
          <button type="button" id="comm-sos" title="Distress beacon: your transponder answers and your position goes out on the open channel, the Royal Fleet hears it too. Fleet Command answers and sends a tug, which fills your tanks. The way home with no propellant or no power.">SOS</button>
        </section>
      </div>
      <div class="console-main">
        <section class="instrument comm-reader" aria-labelledby="comm-read-title" aria-live="polite">
          <h2 class="section" id="comm-read-title">MESSAGE</h2>
          <article id="comm-read"></article>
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
          <h2 class="section" id="bulletin-title">RADIO AND BULLETINS</h2>
          <ol class="task-bulletins radio-timers" id="radio-timers" aria-label="Fleet Command services under way, with the ship time left"></ol>
          <ol class="task-bulletins" id="task-bulletins" aria-label="Radio traffic and sector bulletins, newest first"></ol>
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
  let phase: eDuelStatus | undefined;
  let crewPhase: eCrewStatus | undefined;
  let alertUntil = 0;
  let unread = true;

  const inbox = communication.querySelector<HTMLOListElement>('#comm-inbox')!;
  const reader = communication.querySelector<HTMLElement>('#comm-read')!;
  const unreadCount = communication.querySelector<HTMLElement>('#comm-unread')!;
  const bulletins = communication.querySelector<HTMLOListElement>('#task-bulletins')!;
  const timerBoard = communication.querySelector<HTMLElement>('#radio-timers')!;
  const score = communication.querySelector<HTMLElement>('#run-score')!;
  const survived = communication.querySelector<HTMLElement>('#run-time')!;
  const kills = communication.querySelector<HTMLElement>('#run-kills')!;
  const tasks = communication.querySelector<HTMLElement>('#run-tasks')!;
  const dock = communication.querySelector<HTMLElement>('#run-dock')!;
  const seed = communication.querySelector<HTMLElement>('#run-seed')!;
  let inboxKey = '';
  let readKey = '';
  /** The message on the reader: the briefing until another is chosen. */
  let selected = 'brief';
  const seen = new Set<string>(['brief']);
  let lastBulletin: SectorRun['bulletins'][number] | undefined | null = null;

  interface Message { id: string; lamp: string; title: string; reward: string; body: string[]; meta: string[] }

  /** The opening message: how to play, then the first order. */
  function briefing(run: SectorRun): Message {
    const first = run.missions[0];
    return {
      id: 'brief', lamp: 'BRIEF', title: 'Orders from Fleet Command', reward: '',
      body: [
        `${run.duel.player.identity.name}, you raid the Royal Fleet alone. Stay unseen as long as you can: whoever is heard first dies first.`,
        'NAV is the plot and helm. RMB, or COURSE [C] then a click, sets a destination; SHIFT+RMB, or PLOT [T] then a click per point, lays waypoints; STOP [H] brakes. Contacts start as bearings: passive sensors are silent, RADAR [R] gives range but every ship hears it.',
        'WPN is the radar scope and the tubes. Select a hostile contact, let fire control LOCK it, then fire SALVO [SPACE]. TRACK continuously follows the contact before launch; ILLUM supports a round afterward. FAST prefers semi-active guidance, so keep illumination to maintain that channel, even after seeker opening. You may release LOCK or change targets: unsupported FAST follows its last estimate until its active seeker can acquire. Another shot at the same target does not interrupt support. ARM follows radar or jammer emissions, then heat, without LOCK. A true datalink uses ship track updates, not illumination; neither fitted round uses it. Yellow RWR bearings mean tracking; red means illumination or an active seeker.',
        'COMM holds your orders and runs at ×1 while you read; the stations run at ×60. Hold slow inside 500 km of New Khiva to restock and refuel.',
        first ? `First order: ${first.title}. ${first.detail}` : 'Stand by for orders.',
      ],
      meta: ['Open NAV to begin.'],
    };
  }

  function taskMessage(run: SectorRun, mission: Mission, time: number): Message {
    const lamp = mission.status === eMissionStatus.Open ? (seen.has(`m${mission.id}`) ? 'OPEN' : 'NEW') : mission.status === eMissionStatus.Done ? 'DONE' : 'FAILED';
    const meta: string[] = [`Received ${shipTime(mission.posted_s)}`];
    const ids = mission.targetIds ?? (mission.targetId !== undefined ? [mission.targetId] : []);
    if (ids.length > 0 && mission.kind !== eMissionKind.Identify) {
      const ships = run.duel.encounter.ships;
      const down = ids.filter((id) => ships.find((ship) => ship.id === id)?.weapons.destroyed ?? true).length;
      meta.push(`Destroyed ${down} / ${ids.length}`);
    }
    if (mission.marker) meta.push(`On NAV: ${mission.marker}`);
    if (mission.deadline_s !== undefined && mission.status === eMissionStatus.Open) meta.push(`${Math.max(0, Math.ceil((mission.deadline_s - time) / 60))} min left`);
    if (mission.closed_s !== undefined) meta.push(`${mission.status === eMissionStatus.Done ? 'Completed' : 'Failed'} ${shipTime(mission.closed_s)}`);
    return { id: `m${mission.id}`, lamp, title: mission.title, reward: `+${mission.reward}`, body: [mission.detail], meta };
  }

  /** A letter from Fleet Command (a conduct warning): NEW until opened. */
  function letterMessage(letter: Letter): Message {
    const id = `l${letter.id}`;
    return { id, lamp: seen.has(id) ? 'READ' : 'NEW', title: letter.title, reward: '', body: letter.body, meta: [`Received ${shipTime(letter.time)}`] };
  }

  function messages(run: SectorRun, time: number): Message[] {
    const open = run.missions.filter((m) => m.status === eMissionStatus.Open).reverse();
    const closed = run.missions.filter((m) => m.status !== eMissionStatus.Open).sort((a, b) => (b.closed_s ?? 0) - (a.closed_s ?? 0));
    const letters = [...run.letters].reverse().map(letterMessage);
    return [briefing(run), ...letters, ...open.map((m) => taskMessage(run, m, time)), ...closed.map((m) => taskMessage(run, m, time))];
  }

  const supplyButton = communication.querySelector<HTMLButtonElement>('#comm-supply')!;
  const repairButton = communication.querySelector<HTMLButtonElement>('#comm-repair')!;
  const sosButton = communication.querySelector<HTMLButtonElement>('#comm-sos')!;
  supplyButton.addEventListener('click', () => requests?.request(eServiceKind.Supply));
  repairButton.addEventListener('click', () => requests?.request(eServiceKind.Repair));
  // One press sends the SOS (players took the old press-twice guard for a dead button).
  sosButton.addEventListener('click', () => requests?.sos());
  const reportButtons = [...communication.querySelectorAll<HTMLButtonElement>('[data-call]')];
  for (const button of reportButtons) button.addEventListener('click', () => requests?.report(button.dataset.call as eRadioCall));

  const relabel = (element: HTMLElement, text: string) => { if (element.textContent !== text) element.textContent = text; };

  function updateRequests(run: SectorRun): void {
    for (const [kind, button, name] of [[eServiceKind.Supply, supplyButton, 'SUPPLY'], [eServiceKind.Repair, repairButton, 'REPAIR']] as const) {
      const service = run.services[kind];
      const home = !service && nearBase(run);
      // The key keeps its name: a service under way is listed with its countdown on the radio.
      relabel(button, name);
      button.setAttribute('aria-pressed', String(!!service));
      button.disabled = run.over || run.duel.player.weapons.destroyed || !!service || home;
    }
    // The tug repairing alongside holds the key too; once it heads home, a new SOS calls another.
    const repairing = run.tug?.phase === 'alongside' ? run.tug : null;
    sosButton.setAttribute('aria-pressed', String(!!run.sos || !!repairing));
    sosButton.disabled = run.over || run.duel.player.weapons.destroyed || !!run.sos || !!repairing;
    // A call with nothing to report (CONTACT or LOST without a selected track) is greyed out.
    const track = requests?.selectedTrack() ?? null;
    for (const button of reportButtons) button.disabled = !requests || netReport(run, button.dataset.call as eRadioCall, track) === null;
  }

  // Services under way head the radio's traffic in blue, each with its countdown in the time
  // column; they leave the list when done.
  function updateTimers(run: SectorRun, time: number): void {
    const timers = radioTimers(run);
    while (timerBoard.childElementCount > timers.length) timerBoard.lastElementChild!.remove();
    for (const [i, timer] of timers.entries()) {
      let item = timerBoard.children[i] as HTMLElement | undefined;
      if (!item) {
        item = document.createElement('li');
        const left = document.createElement('span');
        left.className = 'report-time';
        item.append(left, document.createElement('span'));
        timerBoard.append(item);
      }
      relabel(item.children[0] as HTMLElement, timer.until_s === null ? '' : shipTime(Math.max(0, timer.until_s - time)));
      relabel(item.children[1] as HTMLElement, `${timer.label} ${timer.state}`);
    }
    timerBoard.hidden = timers.length === 0;
  }

  function updateRun(run: SectorRun, time: number): void {
    updateRequests(run);
    updateTimers(run, time);
    score.textContent = String(run.score);
    survived.textContent = shipTime(run.survived_s);
    kills.textContent = String(run.kills);
    const done = run.missions.filter((m) => m.status === eMissionStatus.Done).length;
    tasks.textContent = `${done} / ${run.missions.filter((m) => m.status === eMissionStatus.Open).length} open`;
    dock.textContent = run.docked ? 'RESTOCKING' : 'AWAY';
    seed.textContent = String(run.seed);
    const all = messages(run, time);
    const unseen = all.filter((m) => m.lamp === 'NEW').length;
    unreadCount.textContent = unseen > 0 ? `${unseen} NEW` : '';
    const key = all.map((m) => `${m.id}:${m.lamp}`).join('|') + `#${selected}`;
    if (key !== inboxKey) {
      inboxKey = key;
      inbox.replaceChildren(...all.map((message) => {
        const item = document.createElement('li');
        item.dataset.lamp = message.lamp.toLowerCase();
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-pressed', String(message.id === selected));
        const lamp = document.createElement('span');
        lamp.className = 'comm-lamp';
        lamp.textContent = message.lamp;
        const title = document.createElement('span');
        title.className = 'comm-title';
        title.textContent = message.title;
        const reward = document.createElement('span');
        reward.className = 'task-reward';
        reward.textContent = message.reward;
        button.append(lamp, title, reward);
        button.addEventListener('click', () => {
          selected = message.id;
          seen.add(message.id);
          inboxKey = '';
          readKey = '';
        });
        item.append(button);
        return item;
      }));
    }
    const shown = all.find((m) => m.id === selected) ?? all[0];
    const read = `${shown.id}:${shown.lamp}:${shown.meta.join('|')}`;
    if (read !== readKey) {
      readKey = read;
      const head = document.createElement('header');
      const title = document.createElement('h3');
      title.textContent = shown.title;
      const reward = document.createElement('span');
      reward.className = 'task-reward';
      reward.textContent = shown.reward;
      head.append(title, reward);
      const body = shown.body.map((text) => {
        const paragraph = document.createElement('p');
        paragraph.textContent = text;
        return paragraph;
      });
      const meta = document.createElement('p');
      meta.className = 'task-note';
      meta.textContent = shown.meta.join(' · ');
      reader.replaceChildren(head, ...body, meta);
    }
    if (run.bulletins.at(-1) !== lastBulletin) {
      const fresh = lastBulletin !== null;
      lastBulletin = run.bulletins.at(-1);
      bulletins.replaceChildren(...[...run.bulletins].reverse().slice(0, 12).map(entry => {
        const item = document.createElement('li');
        if (entry.kind) item.dataset.kind = entry.kind;
        item.dataset.level = entry.level;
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

  function update(status: eDuelStatus, entries: readonly CombatFeedbackEntry[], now: number, run?: SectorRun, time = 0): void {
    if (run) updateRun(run, time);
    if (unread && tab.getAttribute('aria-selected') === 'true') {
      unread = false;
      tab.removeAttribute('data-unread');
      tab.setAttribute('aria-label', 'Communications');
      tab.removeAttribute('title');
    }
    const crewStatus = run?.duel.player.crew.status;
    if (status !== phase || crewStatus !== crewPhase) {
      phase = status;
      crewPhase = crewStatus;
      const evacuating = crewStatus === eCrewStatus.Evacuating;
      phaseLabel.textContent = evacuating ? 'CREW EVACUATING' : phases[status].label;
      phaseDetail.textContent = evacuating ? 'Burevestnik is lost. Crew evacuation is in progress.' : phases[status].detail;
      bar.dataset.phase = status;
      if (status !== eDuelStatus.Active && status !== eDuelStatus.Resolving) {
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
        item.dataset.level = entry.level;
        const stamp = document.createElement('span');
        stamp.className = 'report-time';
        stamp.textContent = shipTime(entry.time);
        const text = document.createElement('strong');
        text.textContent = entry.text;
        item.append(stamp, text);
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
      alert.dataset.power = current.power ?? '';
      alert.textContent = current.text;
      alertUntil = now + 6000;
    }
    if (!alert.hidden && now >= alertUntil) alert.hidden = true;
  }
  update(eDuelStatus.Active, [], 0);
  return update;
}
