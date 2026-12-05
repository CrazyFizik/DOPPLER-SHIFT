// The bridge log on NAV and WEAPON: the newest combat reports and sector bulletins in one short
// list, newest first, as the message log of a bridge simulator. COMMUNICATIONS keeps the full
// combat log and the task board.
import type { CombatFeedbackEntry } from '../game/combatFeedback';
import type { Bulletin } from '../game/sector';

const LINES = 24;

function stamp(seconds: number): string {
  const whole = Math.floor(seconds);
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

export function createEventLog(parent: HTMLElement) {
  const box = document.createElement('section');
  box.className = 'instrument event-log';
  box.dataset.box = 'log';
  box.setAttribute('aria-labelledby', 'event-log-title');
  box.innerHTML = '<h2 class="section" id="event-log-title">LOG</h2><ol class="event-lines" aria-label="Bridge log, newest first"></ol>';
  parent.append(box);
  const list = box.querySelector<HTMLOListElement>('ol')!;
  let lastReport: CombatFeedbackEntry | undefined;
  let lastBulletin: Bulletin | undefined;

  return (reports: readonly CombatFeedbackEntry[], bulletins: readonly Bulletin[]): void => {
    if (reports.at(-1) === lastReport && bulletins.at(-1) === lastBulletin) return;
    lastReport = reports.at(-1);
    lastBulletin = bulletins.at(-1);
    const lines = [
      ...reports.slice(-LINES).map(entry => ({ time: entry.time, text: entry.text, level: entry.level, kind: entry.kind as string })),
      // An SOS intercept keeps its own kind, so the log shows it in the distress colour.
      ...bulletins.slice(-LINES).map(entry => ({ time: entry.time, text: entry.text, level: entry.level, kind: entry.kind ?? 'bulletin' })),
    ].sort((a, b) => b.time - a.time).slice(0, LINES);
    list.replaceChildren(...lines.map(line => {
      const item = document.createElement('li');
      item.dataset.kind = line.kind;
      item.dataset.level = line.level;
      const time = document.createElement('span');
      time.className = 'report-time';
      time.textContent = stamp(line.time);
      const text = document.createElement('span');
      text.textContent = line.text;
      item.append(time, text);
      return item;
    }));
  };
}
