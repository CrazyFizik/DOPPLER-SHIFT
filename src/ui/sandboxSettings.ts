import { eSoundGroup } from '../audio/enums';
import type { SoundSwitches } from '../audio/SoundSwitches';
import { Palette } from '../game/Palette';
import { selectPalette } from './displaySettings';
import { HIT_EFFECT_NAMES, HIT_EFFECTS, setHitEffect } from './hitEffects';
import { AUTOPILOT_TIER, pilotLabel, PILOT_KINDS } from '../sim/flight/installed';
import { createParameterDialog } from './parameterTable';

import { bindButtons } from './bindButtons';
import { openPicker, type Choice } from './flightPicker';
import { DYNAMICS_FAMILIES, familyOf, massLawOf } from './sandboxModels';
import { DEFAULT_INTEGRATION_METHOD, INTEGRATION_METHOD_LABELS, INTEGRATION_METHODS } from '../sim/physics/integrator';
import { SIMULATION_RATES, type SimulationRate } from '../sim/clock';
import './sandboxSettings.css';
import type { eFlightModelId, ePilotKind } from '../sim/flight/enums';
import type { eIntegrationMethod } from '../sim/physics/enums';

function integrationLabel(method: eIntegrationMethod): string {
  const label = INTEGRATION_METHOD_LABELS[method].toUpperCase();
  if (method === DEFAULT_INTEGRATION_METHOD) {
    return label;
  }
  return label + ' / EXPERIMENTAL';
}

function simulationStepLabel(rate: SimulationRate): string {
  return rate === 1 ? '1 S / DEFAULT' : `1/${rate} S / FINE`;
}

function setting(id: string, caption: string, key: string): string {
  return `<button type="button" id="hud-${id}-button" data-key="${key}" aria-keyshortcuts="${key.toUpperCase()}" aria-haspopup="dialog">
    <span class="setting-caption">${caption}</span><kbd aria-hidden="true">${key.toUpperCase()}</kbd>
    <span class="setting-value" id="hud-${id}"></span></button>`;
}

/** The run's seed, to read or to copy as a link that opens the same sector. */
function seedBox(seed: number): HTMLElement {
  const box = document.createElement('fieldset');
  box.className = 'hit-effects run-seed';
  box.innerHTML = '<legend>RUN</legend><label>SEED <input type="text" readonly size="10" aria-label="Seed of this run"></label><button type="button">COPY LINK</button>';
  const field = box.querySelector('input')!;
  const copy = box.querySelector('button')!;
  field.value = String(seed);
  field.addEventListener('focus', () => field.select());
  const url = new URL(location.href);
  url.searchParams.set('seed', String(seed));
  copy.title = 'Copy an address that opens this sector again';
  copy.addEventListener('click', () => {
    // An embedded page may be refused the clipboard. The number is then selected for Ctrl+C.
    const written = navigator.clipboard?.writeText(url.href) ?? Promise.reject(new Error('No clipboard'));
    written.then(() => {
      copy.textContent = 'COPIED';
      setTimeout(() => { copy.textContent = 'COPY LINK'; }, 1_500);
    }, () => field.focus());
  });
  return box;
}

export class SandboxSettings {
  private readonly launcher: HTMLButtonElement;
  private readonly dialog: HTMLDialogElement;
  private readonly modelName: HTMLElement;
  private readonly massLaw: HTMLElement;
  private readonly pilotName: HTMLElement;
  private readonly integrationName: HTMLElement;
  private readonly simulationStep: HTMLElement;
  private readonly modelButton: HTMLButtonElement;
  private readonly massButton: HTMLButtonElement;
  private readonly pilotButton: HTMLButtonElement;
  private readonly integrationButton: HTMLButtonElement;
  private readonly simulationStepButton: HTMLButtonElement;

  constructor(topbar: HTMLElement, commands: ReadonlyMap<string, () => void>, sounds: SoundSwitches, onOpen?: () => void, devMode = false, seed?: number) {
    this.launcher = document.createElement('button');
    this.launcher.type = 'button';
    this.launcher.id = 'hud-settings-button';
    this.launcher.textContent = 'SETTINGS';
    this.launcher.setAttribute('aria-haspopup', 'dialog');
    this.launcher.setAttribute('aria-controls', 'sandbox-settings-dialog');
    this.launcher.setAttribute('aria-expanded', 'false');

    this.dialog = document.createElement('dialog');
    this.dialog.id = 'sandbox-settings-dialog';
    this.dialog.className = 'flight-picker';
    this.dialog.setAttribute('aria-labelledby', 'sandbox-settings-title');
    this.dialog.innerHTML = `<header><h2 id="sandbox-settings-title">SETTINGS</h2>
      <button type="button" aria-keyshortcuts="Escape">CLOSE <kbd>ESC</kbd></button></header>`;
    const close = this.dialog.querySelector('button')!;
    close.addEventListener('click', () => this.dialog.close());
    const group = document.createElement('div');
    group.className = 'flight-setting-groups';
    group.hidden = !devMode;
    group.innerHTML = `${setting('model', 'DYNAMICS', 'm')}
      ${setting('mass-law', 'MASS LAW', 'b')}
      ${setting('pilot', 'AUTOPILOT', 'p')}
      ${setting('integration', 'INTEGRATOR', 'i')}
      ${setting('simulation-step', 'SIMULATION STEP', 'u')}`;
    this.modelName = group.querySelector('#hud-model')!;
    this.massLaw = group.querySelector('#hud-mass-law')!;
    this.pilotName = group.querySelector('#hud-pilot')!;
    this.integrationName = group.querySelector('#hud-integration')!;
    this.simulationStep = group.querySelector('#hud-simulation-step')!;
    this.modelButton = group.querySelector('#hud-model-button')!;
    this.massButton = group.querySelector('#hud-mass-law-button')!;
    this.pilotButton = group.querySelector('#hud-pilot-button')!;
    this.integrationButton = group.querySelector('#hud-integration-button')!;
    this.simulationStepButton = group.querySelector('#hud-simulation-step-button')!;
    bindButtons(group, commands);
    this.dialog.append(group);
    // DISPLAY: visual console overlays that can be toggled off for clarity.
    const display = document.createElement('fieldset');
    display.className = 'hit-effects';
    display.innerHTML = '<legend>DISPLAY</legend>';
    const crt = document.createElement('button');
    crt.type = 'button';
    crt.textContent = 'CRT SCANLINES';
    const app = document.getElementById('app');
    crt.setAttribute('aria-pressed', String(!app?.classList.contains('no-crt')));
    crt.addEventListener('click', () => {
      const disabled = app?.classList.toggle('no-crt') ?? false;
      crt.setAttribute('aria-pressed', String(!disabled));
    });
    const fpsToggle = document.createElement('button');
    fpsToggle.type = 'button';
    fpsToggle.textContent = 'FPS COUNTER';
    const fpsBadge = document.getElementById('hud-fps');
    fpsToggle.setAttribute('aria-pressed', String(!fpsBadge?.hidden));
    fpsToggle.addEventListener('click', () => {
      if (!fpsBadge) return;
      fpsBadge.hidden = !fpsBadge.hidden;
      fpsToggle.setAttribute('aria-pressed', String(!fpsBadge.hidden));
    });
    // The two phosphors: one key each, the lit one is on.
    const palettes = Palette.Ids.map((id) => {
      const key = document.createElement('button');
      key.type = 'button';
      key.textContent = Palette.NameOf(id);
      key.title = `Draw the bridge in the ${Palette.NameOf(id)} palette`;
      key.addEventListener('click', () => {
        selectPalette(id);
        for (const other of palettes) other.key.setAttribute('aria-pressed', String(other.id === id));
      });
      key.setAttribute('aria-pressed', String(id === Palette.Id));
      return { id, key };
    });
    display.append(...palettes.map(({ key }) => key), crt, fpsToggle);
    this.dialog.append(display);
    // SOUND: the two groups of sounds, each with its own key.
    const sound = document.createElement('fieldset');
    sound.className = 'hit-effects';
    sound.innerHTML = '<legend>SOUND</legend>';
    for (const [soundGroup, label, tip] of [
      [eSoundGroup.Hits, 'HIT SOUNDS', 'Point defence, our hits and misses, damage to our ship'],
      [eSoundGroup.Signals, 'CLICKS, ALARMS', 'The clicks of the keys, the double beep of a round, the SCRAM call and a distress call'],
    ] as const) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.textContent = label;
      toggle.title = tip;
      toggle.setAttribute('aria-pressed', String(sounds.On(soundGroup)));
      toggle.addEventListener('click', () => {
        sounds.Toggle(soundGroup);
        toggle.setAttribute('aria-pressed', String(sounds.On(soundGroup)));
      });
      sound.append(toggle);
    }
    this.dialog.append(sound);
    // EFFECTS: bursts on the plot, the glass of the tube and the running threat lines.
    const effects = document.createElement('fieldset');
    effects.className = 'hit-effects';
    effects.innerHTML = '<legend>EFFECTS</legend>';
    for (const key of Object.keys(HIT_EFFECT_NAMES) as (keyof typeof HIT_EFFECT_NAMES)[]) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.textContent = HIT_EFFECT_NAMES[key];
      toggle.setAttribute('aria-pressed', String(HIT_EFFECTS[key]));
      toggle.addEventListener('click', () => {
        setHitEffect(key, !HIT_EFFECTS[key]);
        toggle.setAttribute('aria-pressed', String(HIT_EFFECTS[key]));
      });
      effects.append(toggle);
    }
    this.dialog.append(effects);
    if (seed !== undefined) this.dialog.append(seedBox(seed));
    // The balance table: developer/research view only (`?dev` or dev build).
    const parameters = createParameterDialog();
    const parametersButton = document.createElement('button');
    parametersButton.type = 'button';
    parametersButton.className = 'parameters-button';
    parametersButton.textContent = 'KEY PARAMETERS';
    parametersButton.title = 'Radar, EW, torpedo, point defence, ship and AI numbers the game runs with now';
    parametersButton.hidden = !devMode;
    parametersButton.addEventListener('click', () => {
      this.dialog.close();
      parameters.showModal();
    });
    this.dialog.append(parametersButton);
    const visibleButtons = (): HTMLButtonElement[] =>
      [...this.dialog.querySelectorAll<HTMLButtonElement>('button')].filter(b => !b.hidden && !b.closest('[hidden]'));
    this.dialog.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
      if (event.key === 'Tab') {
        const items = visibleButtons();
        const last = items.at(-1) ?? close;
        if (event.shiftKey && document.activeElement === close) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          close.focus();
        }
        return;
      }
      if (group.hidden) return;
      const key = event.code.startsWith('Key') ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
      const button = [...group.querySelectorAll<HTMLButtonElement>('button[data-key]')].find(b => b.dataset.key === key);
      if (button) {
        event.preventDefault();
        if (!event.repeat) button.click();
      }
    });
    this.launcher.addEventListener('click', () => {
      if (this.dialog.open) return;
      onOpen?.();
      this.dialog.showModal();
      this.launcher.setAttribute('aria-expanded', 'true');
      (group.hidden ? palettes[0].key : this.modelButton).focus();
    });
    this.dialog.addEventListener('close', () => {
      this.launcher.setAttribute('aria-expanded', 'false');
      this.launcher.focus();
    });
    document.body.append(this.dialog);
    topbar.append(this.launcher);
  }

  update(model: eFlightModelId, pilot: ePilotKind, method: eIntegrationMethod): void {
    this.modelName.textContent = model.toUpperCase() + ' / ' + familyOf(model).name;
    this.massLaw.textContent = massLawOf(model).toUpperCase();
    this.pilotName.textContent = `TIER ${AUTOPILOT_TIER[pilot]} / ${pilotLabel(model, pilot)}`;
    this.integrationName.textContent = integrationLabel(method);
  }

  openModels(current: eFlightModelId, select: (model: eFlightModelId) => void): void {
    const choices: Choice<eFlightModelId>[] = [];
    const mass = massLawOf(current);
    for (const family of DYNAMICS_FAMILIES) {
      const codes = family.constant.toUpperCase() + '/' + family.variable.toUpperCase();
      choices.push({ value: family[mass], label: codes + ' / ' + family.name, shortcut: family.shortcut });
    }
    openPicker(this.dialog.open ? this.modelButton : this.launcher, 'Flight dynamics', choices, current, select);
  }

  openMass(current: eFlightModelId, select: (model: eFlightModelId) => void): void {
    const family = familyOf(current);
    const choices: Choice<eFlightModelId>[] = [
      { value: family.constant, label: family.constant.toUpperCase() + ' / CONSTANT', shortcut: '1' },
      { value: family.variable, label: family.variable.toUpperCase() + ' / VARIABLE', shortcut: '2' },
    ];
    openPicker(this.dialog.open ? this.massButton : this.launcher, 'Mass law', choices, current, select);
  }

  openPilots(model: eFlightModelId, current: ePilotKind, select: (pilot: ePilotKind) => void): void {
    const choices = PILOT_KINDS.map((value, index) => ({
      value, label: `TIER ${AUTOPILOT_TIER[value]} / ${pilotLabel(model, value)}`, shortcut: String(index + 1),
    }));
    openPicker(this.dialog.open ? this.pilotButton : this.launcher, 'Autopilot', choices, current, select);
  }

  openIntegration(current: eIntegrationMethod, select: (method: eIntegrationMethod) => void): void {
    const choices = INTEGRATION_METHODS.map((value, index) => ({
      value, label: integrationLabel(value), shortcut: String(index + 1),
    }));
    openPicker(this.dialog.open ? this.integrationButton : this.launcher, 'Physics integration', choices, current, select);
  }

  updateSimulationStep(rate: SimulationRate): void {
    this.simulationStep.textContent = simulationStepLabel(rate);
  }

  openSimulationStep(current: SimulationRate, select: (rate: SimulationRate) => void): void {
    const choices = SIMULATION_RATES.map((value, index) => ({
      value, label: simulationStepLabel(value), shortcut: String(index + 1),
    }));
    openPicker(this.dialog.open ? this.simulationStepButton : this.launcher, 'Simulation step (game seconds)', choices, current, select);
  }
}
