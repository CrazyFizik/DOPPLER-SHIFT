/** Switch workstations without replacing instruments or interrupting the shared encounter. */
export function createBridgeStations(onSwitch: (next: string) => void) {
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('#station-tabs [role="tab"]')];
  const navigation = document.getElementById('station-navigation')!;
  const sensors = document.getElementById('sensor-station')!;
  // The passive-sensor and signature readouts show on both stations: the sensor box sits on both.
  const weaponOnly = [...sensors.querySelectorAll<HTMLElement>('[data-weapon-only]')]
    .filter(item => item.id !== 'hud-mti' && !item.classList.contains('row'));
  for (const row of sensors.querySelectorAll<HTMLElement>('[data-box="sensors"] .row')) row.hidden = false;
  // MTI (the clutter filter) shapes the NAV plot too: it fills the sixth EW key there.
  document.getElementById('hud-mti')!.hidden = false;
  const sensorControls = document.getElementById('hud-sensors-title')!.closest('section')!;
  const ewControls = document.getElementById('hud-ew-title')!.closest('section')!;
  const weaponSystems = document.getElementById('weapon-systems')!;
  const weaponLayout = weaponSystems.parentElement!;
  const radar = document.getElementById('hud-radar-button')!;
  const radarName = document.getElementById('hud-radar-name')!;
  const fc = document.getElementById('hud-fc-button')!;
  const ewHeading = document.getElementById('hud-ew-title')!;
  ewControls.hidden = true;
  weaponSystems.append(sensorControls);

  // Keys sit with the readouts they act on: ORDER holds the flight-order keys; FIRE is a
  // wide key in WEAPON CONTROL under the tube lamps; the radar and EW keys form a 2-column keypad
  // in the EW box. Buttons keep their ids and listeners; only their parent changes.
  function keyboard(box: string, title: string, columns: string[][]): HTMLElement {
    const section = document.createElement('section');
    section.className = 'instrument keyboard';
    section.dataset.box = box;
    const heading = document.createElement('h2');
    heading.className = 'section';
    heading.textContent = title;
    const body = document.createElement('div');
    body.className = 'deck-cols';
    for (const selectors of columns) {
      const keys = document.createElement('div');
      keys.className = 'deck-keys';
      for (const selector of selectors) keys.append(document.querySelector<HTMLElement>(selector)!);
      body.append(keys);
    }
    section.append(heading, body);
    return section;
  }
  // Two rows of two: the plot tools (PLOT, COURSE) over the flight keys (STOP, KEEP).
  const helm = keyboard('helm', 'ORDER', [['[data-order="plot"]', '[data-order="stop"]'], ['[data-order="course-tool"]', '[data-order="course"]']]);
  navigation.append(helm);
  // ORDER carries the order being executed: the readout and its warnings sit above its keys.
  const order = document.querySelector<HTMLElement>('[data-box="order"]')!;
  helm.querySelector('.section')!.after(...[...order.children].filter(child => !child.classList.contains('section')));
  order.hidden = true;
  // HELM: the minimum for flying and fighting. Acceleration, rotation, fuel mass, thrust and
  // the jets stay on ENGINEERING.
  const ownShip = document.querySelector<HTMLElement>('[data-box="nav"]')!;
  ownShip.querySelector('.section')!.textContent = 'HELM';
  for (const id of ['hud-pos', 'hud-acc', 'hud-hdg', 'hud-rot']) document.getElementById(id)!.parentElement!.hidden = true;
  // TV (the autopilot's target speed) closes HELM; HULL stays on ENG with the sections.
  for (const id of ['hud-dv', 'hud-tv']) ownShip.append(document.getElementById(id)!.parentElement!);
  document.querySelector<HTMLElement>('[data-box="engine"]')!.hidden = true;
  // The keys both stations share come first, so they keep their places; WEAPON adds its own after.
  const ewKeys = document.createElement('div');
  ewKeys.className = 'deck-keys ew-keys';
  // Rows of two: the left column is our own emitters and the radar picture (RADAR, MTI, XPDR),
  // the right one the countermeasures (JAM, CHAFF, DRFM); WEAPON adds FC and CH as a fourth row.
  for (const selector of ['#hud-radar-button', '#hud-jam-button', '#hud-mti', '#hud-chaff-button',
    '#hud-xpdr-button', '#hud-drfm-button', '#hud-fc-button', '[data-key="f"]']) {
    ewKeys.append(document.querySelector<HTMLElement>(selector)!);
  }
  sensorControls.append(ewKeys);
  document.getElementById('hud-sensors-title')!.textContent = 'EW & COUNTERMEASURES';

  // Each tactical station: the plot or scope, then two columns. The inner one, next to the
  // instrument, is our own ship: own ship, helm, EW and the log. The outer one is the fight from
  // the top down: weapon control, the selected target, and the contacts to pick from.
  const LAYOUT: Record<string, { inner: string[]; outer: string[] }> = {
    'station-navigation': { inner: ['nav', 'helm', 'sensors', 'log'], outer: ['weapon', 'target', 'contacts'] },
    // NAV's WEAPON CONTROL and WPN's WEAPONS are separate panels: WEAPONS has a loader per tube.
    'station-weapon': { inner: ['nav', 'sensors', 'spectrum', 'log'], outer: ['weapons', 'target', 'contacts'] },
  };
  const boxes = new Map([...document.querySelectorAll<HTMLElement>('[data-box]')].map(box => [box.dataset.box!, box]));
  const columns = new Map<HTMLElement, { inner: HTMLElement; outer: HTMLElement }>();
  for (const station of [navigation, weaponLayout]) {
    const inner = document.createElement('div');
    inner.className = 'console-col col-inner';
    const outer = document.createElement('div');
    outer.className = 'console-col col-outer';
    station.append(inner, outer);
    columns.set(station, { inner, outer });
  }
  function arrange(station: HTMLElement, layout: { inner: string[]; outer: string[] }): void {
    const { inner, outer } = columns.get(station)!;
    // The (now empty) sensor station moves too: the HUD reads the active station from its parent.
    station.append(sensors);
    for (const name of layout.inner) inner.append(boxes.get(name)!);
    for (const name of layout.outer) outer.append(boxes.get(name)!);
  }
  arrange(weaponLayout, LAYOUT['station-weapon']);
  arrange(navigation, LAYOUT['station-navigation']);

  // The columns are drawn in design pixels and scaled so the inner column's boxes fill the window
  // height exactly; the panel never takes more than 40 % of the width. Every box keeps its place
  // and proportions on any screen, including under OS display scaling.
  const DESIGN_HEIGHT = 860;
  const DESIGN_WIDTH = 300 + 290 + 8;
  const topbar = document.getElementById('topbar')!;
  const fit = () => {
    const byHeight = (window.innerHeight - topbar.getBoundingClientRect().height) / DESIGN_HEIGHT;
    const byWidth = window.innerWidth * 0.4 / DESIGN_WIDTH;
    const scale = Math.max(0.6, Math.min(1.6, byHeight, byWidth));
    document.documentElement.style.setProperty('--ui-scale', scale.toFixed(3));
  };
  window.addEventListener('resize', fit);
  fit();
  // Fire control has no separate switch on NAV: RADAR there drives both radars.
  weaponOnly.push(fc);
  fc.hidden = true;
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')!)!);
  let active = navigation.id;

  function activate(index: number): void {
    const next = panels[index];
    if (active === next.id) return;
    onSwitch(next.id);
    if (next === navigation) arrange(navigation, LAYOUT['station-navigation']);
    else if (next.id === 'station-weapon') arrange(weaponLayout, LAYOUT['station-weapon']);
    if (next === navigation || next.id === 'station-weapon') {
      const onNav = next === navigation;
      radarName.textContent = onNav ? 'RADAR' : 'NAV RADAR';
      radar.title = onNav ? 'Toggle search and fire-control radars together' : 'Toggle the search radar. Transmitting reveals your radar to listening ships.';
      ewHeading.textContent = onNav ? 'EW' : 'DEFENCE';
    }
    for (const detail of weaponOnly) detail.hidden = next.id !== 'station-weapon';
    active = next.id;
    tabs.forEach((tab, i) => {
      panels[i].hidden = i !== index;
      tab.tabIndex = i === index ? 0 : -1;
      tab.setAttribute('aria-selected', String(i === index));
    });
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activate(index));
    tab.addEventListener('keydown', event => {
      let next: number;
      switch (event.key) {
        case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
        case 'ArrowRight': next = (index + 1) % tabs.length; break;
        case 'Home': next = 0; break;
        case 'End': next = tabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      activate(next);
      tabs[next].focus();
    });
  });

  return {
    get active() { return active; },
    /** Open a station by its panel id. */
    show(id: string): void {
      const index = panels.findIndex((panel) => panel.id === id);
      if (index >= 0) activate(index);
    },
    shortcutAvailable(key: string): boolean {
      if (key === 'pan') return active === navigation.id;
      const buttons = document.querySelectorAll<HTMLButtonElement>(`button[data-key="${key}"]:enabled`);
      return [...buttons].some(button => !button.closest('[hidden]'));
    },
  };
}
