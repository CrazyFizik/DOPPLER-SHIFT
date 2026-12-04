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
  const label = INTEGRATION_METHOD_LABELS[method];
  if (method === DEFAULT_INTEGRATION_METHOD) {
    return label;
  }
  return label + ' · Experimental';
}

function simulationStepLabel(rate: SimulationRate): string {
  return rate === 1 ? '1 s · Default' : `1/${rate} s · Fine`;
}

function setting(id: string, caption: string, key: string): string {
  return `<button type="button" id="hud-${id}-button" data-key="${key}" aria-keyshortcuts="${key.toUpperCase()}" aria-haspopup="dialog">
    <span class="setting-caption">${caption}</span><kbd aria-hidden="true">${key.toUpperCase()}</kbd>
    <span class="setting-value" id="hud-${id}"></span></button>`;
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

  constructor(topbar: HTMLElement, commands: ReadonlyMap<string, () => void>, onOpen?: () => void) {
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
    this.dialog.innerHTML = `<header><h2 id="sandbox-settings-title">Settings</h2>
      <button type="button" aria-keyshortcuts="Escape">Close <kbd>Esc</kbd></button></header>`;
    const close = this.dialog.querySelector('button')!;
    close.addEventListener('click', () => this.dialog.close());
    const group = document.createElement('div');
    group.className = 'flight-setting-groups';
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
    // HIT EFFECTS: each part of a torpedo burst on the plot can be switched off.
    const effects = document.createElement('fieldset');
    effects.className = 'hit-effects';
    effects.innerHTML = '<legend>HIT EFFECTS</legend>';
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
    // The balance table: every key number the game runs with, read from its data file.
    const parameters = createParameterDialog();
    const parametersButton = document.createElement('button');
    parametersButton.type = 'button';
    parametersButton.className = 'parameters-button';
    parametersButton.textContent = 'KEY PARAMETERS';
    parametersButton.title = 'Radar, EW, torpedo, point defence, ship and AI numbers the game runs with now';
    parametersButton.addEventListener('click', () => {
      this.dialog.close();
      parameters.showModal();
    });
    this.dialog.append(parametersButton);
    this.dialog.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
      if (event.key === 'Tab') {
        if (event.shiftKey && document.activeElement === close) {
          event.preventDefault();
          this.simulationStepButton.focus();
        } else if (!event.shiftKey && document.activeElement === this.simulationStepButton) {
          event.preventDefault();
          close.focus();
        }
        return;
      }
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
      this.modelButton.focus();
    });
    this.dialog.addEventListener('close', () => {
      this.launcher.setAttribute('aria-expanded', 'false');
      this.launcher.focus();
    });
    document.body.append(this.dialog);
    topbar.append(this.launcher);
  }

  update(model: eFlightModelId, pilot: ePilotKind, method: eIntegrationMethod): void {
    this.modelName.textContent = model.toUpperCase() + ' · ' + familyOf(model).name;
    this.massLaw.textContent = massLawOf(model).toUpperCase();
    this.pilotName.textContent = `TIER ${AUTOPILOT_TIER[pilot]} · ${pilotLabel(model, pilot)}`;
    this.integrationName.textContent = integrationLabel(method);
  }

  openModels(current: eFlightModelId, select: (model: eFlightModelId) => void): void {
    const choices: Choice<eFlightModelId>[] = [];
    const mass = massLawOf(current);
    for (const family of DYNAMICS_FAMILIES) {
      const codes = family.constant.toUpperCase() + '/' + family.variable.toUpperCase();
      choices.push({ value: family[mass], label: codes + ' · ' + family.name, shortcut: family.shortcut });
    }
    openPicker(this.dialog.open ? this.modelButton : this.launcher, 'Flight dynamics', choices, current, select);
  }

  openMass(current: eFlightModelId, select: (model: eFlightModelId) => void): void {
    const family = familyOf(current);
    const choices: Choice<eFlightModelId>[] = [
      { value: family.constant, label: family.constant.toUpperCase() + ' · CONSTANT', shortcut: '1' },
      { value: family.variable, label: family.variable.toUpperCase() + ' · VARIABLE', shortcut: '2' },
    ];
    openPicker(this.dialog.open ? this.massButton : this.launcher, 'Mass law', choices, current, select);
  }

  openPilots(model: eFlightModelId, current: ePilotKind, select: (pilot: ePilotKind) => void): void {
    const choices = PILOT_KINDS.map((value, index) => ({
      value, label: `TIER ${AUTOPILOT_TIER[value]} · ${pilotLabel(model, value)}`, shortcut: String(index + 1),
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
