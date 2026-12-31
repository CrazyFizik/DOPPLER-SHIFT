import { afterEach, expect, test, vi } from 'vitest';
import { radarSwitchOrders } from '../src/input/bridgeRadar';
import { attachInput, commandBindings } from '../src/input/input';
import { followShip, recenterOnShip, type Camera } from '../src/render/camera';
import { vec } from '../src/sim/vec';
import { createRunOverlay } from '../src/ui/runOverlay';

afterEach(() => vi.unstubAllGlobals());

test('right click navigates and keeps tracking; a middle drag pans until V recenters on the current ship', () => {
  const keyboard = new EventTarget();
  vi.stubGlobal('window', keyboard);
  const canvas = Object.assign(new EventTarget(), {
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  });
  const ship = vec(10, 20);
  let cam: Camera = { center: ship, followOffset: vec(0, 0), kmPerPx: 2, widthPx: 800, heightPx: 600 };
  const goTo = vi.fn();
  attachInput(canvas as unknown as HTMLCanvasElement, () => cam, (updated) => (cam = updated), {
    goTo, select: vi.fn(), openModels: vi.fn(), openMass: vi.fn(), nextChannel: vi.fn(), toggleMti: vi.fn(), openSimulationStep: vi.fn(),
    openPilots: vi.fn(), openIntegration: vi.fn(), toggleCourse: vi.fn(), coast: vi.fn(), plotTool: vi.fn(), courseTool: vi.fn(), pursue: vi.fn(), activeTool: () => null, clearTool: vi.fn(), stop: vi.fn(), toggleRadar: vi.fn(), toggleTransponder: vi.fn(), toggleJammer: vi.fn(), startDrfm: vi.fn(), dropChaff: vi.fn(), clearMemory: vi.fn(), startSalvo: vi.fn(), endSalvo: vi.fn(), zoom: vi.fn(), toggleGuides: vi.fn(), toggleTruth: vi.fn(), fireTube: vi.fn(),
    recenter: () => (cam = recenterOnShip(cam, ship)),
    toggleSpectrumHistory: vi.fn(), toggleVesselFilter: vi.fn(),
  });
  const pointer = (event: string, x: number, y: number, buttons = 2) => canvas.dispatchEvent(
    Object.assign(new Event(event), { button: 2, buttons, pointerId: 1, clientX: x, clientY: y }),
  );
  pointer('pointerdown', 40, 60);
  pointer('pointermove', 40, 60);
  pointer('pointerup', 40, 60, 0);
  expect(goTo).toHaveBeenCalledOnce();
  pointer('pointerdown', 40, 60);
  pointer('pointercancel', 40, 60, 0);
  pointer('pointermove', 70, 60, 0);
  expect(cam.followOffset).toEqual(vec(0, 0));
  // A right drag is not a click: it pans (temporary, alongside the middle button).
  pointer('pointerdown', 40, 60);
  pointer('pointermove', 50, 60);
  pointer('pointerup', 50, 60, 0);
  expect(goTo).toHaveBeenCalledOnce();
  expect(cam.followOffset).toBeNull();
  expect(cam.center).toEqual(vec(-10, 20));
  keyboard.dispatchEvent(Object.assign(new Event('keydown'), { key: 'v' }));
  expect(cam.center).toEqual(ship);
  const middle = (event: string, x: number, y: number) => canvas.dispatchEvent(
    Object.assign(new Event(event), { button: 1, buttons: 4, pointerId: 1, clientX: x, clientY: y, preventDefault() {} }),
  );
  middle('pointerdown', 40, 60);
  middle('pointermove', 43, 55);
  middle('pointerup', 43, 55);
  expect(cam.followOffset).toBeNull();
  expect(cam.center).toEqual(vec(4, 10));
  ship.x += 5;
  expect(followShip(cam, ship).center).toEqual(vec(4, 10));
  keyboard.dispatchEvent(Object.assign(new Event('keydown'), { key: 'v' }));
  expect(cam.center).toEqual(ship);
  expect(cam.followOffset).toEqual(vec(0, 0));
});

function salvoControl(hidden: boolean) {
  const heldClass = new Set<string>();
  const button = Object.assign(new EventTarget(), {
    hidden, heldClass,
    disabled: false,
    setPointerCapture: vi.fn(),
    classList: { add: (name: string) => heldClass.add(name), remove: (name: string) => heldClass.delete(name) },
    closest: (selector: string): EventTarget | null => selector === 'button' || (selector === '[hidden]' && button.hidden) ? button : null,
  });
  return button;
}

function bindInput(shortcutAvailable?: (key: string) => boolean, keyboard = new EventTarget()) {
  vi.stubGlobal('window', keyboard);
  const document = Object.assign(new EventTarget(), { hidden: false });
  const button = salvoControl(false);
  const weapon = salvoControl(true);
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: document,
    setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 20, top: 10 }),
  });
  let camera: Camera = { center: vec(0, 0), followOffset: null, kmPerPx: 1, widthPx: 800, heightPx: 600 };
  const handlers = {
    goTo: vi.fn(), select: vi.fn(), openModels: vi.fn(), openMass: vi.fn(), nextChannel: vi.fn(), toggleMti: vi.fn(),
    openPilots: vi.fn(), openIntegration: vi.fn(), openSimulationStep: vi.fn(), toggleCourse: vi.fn(), coast: vi.fn(), plotTool: vi.fn(), courseTool: vi.fn(), pursue: vi.fn(), activeTool: () => null, clearTool: vi.fn(), stop: vi.fn(), toggleRadar: vi.fn(), toggleTransponder: vi.fn(), toggleJammer: vi.fn(), startDrfm: vi.fn(), dropChaff: vi.fn(), clearMemory: vi.fn(), startSalvo: vi.fn(), endSalvo: vi.fn(), toggleGuides: vi.fn(), toggleTruth: vi.fn(), fireTube: vi.fn(),
    recenter: vi.fn(), zoom: vi.fn(), toggleSpectrumHistory: vi.fn(), toggleVesselFilter: vi.fn(),
  };
  const cancelPlotGesture = attachInput(canvas as unknown as HTMLCanvasElement, () => camera, (next) => (camera = next), handlers,
    shortcutAvailable, button as unknown as HTMLButtonElement, weapon as unknown as HTMLButtonElement);
  const press = (code: string, key: string, modifiers: KeyboardEventInit = {}) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { code, key, ...modifiers });
    keyboard.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const release = (code: string, key: string) => keyboard.dispatchEvent(Object.assign(new Event('keyup', { cancelable: true }), { code, key }));
  return { handlers, press, release, canvas, cancelPlotGesture, camera: () => camera, document, keyboard, button, weapon, heldClass: button.heldClass };
}

test('only a plain right-click on NAV asks to pursue a contact at the destination', () => {
  const { canvas, handlers } = bindInput();
  function click(button: number, shiftKey = false): void {
    for (const type of ['pointerdown', 'pointerup']) {
      canvas.dispatchEvent(Object.assign(new Event(type), { button, shiftKey, clientX: 300, clientY: 200, pointerId: 1 }));
    }
  }
  click(2);
  expect(handlers.goTo).toHaveBeenLastCalledWith(expect.anything(), false, true);
  click(2, true);
  expect(handlers.goTo).toHaveBeenLastCalledWith(expect.anything(), true, false);
  Object.assign(handlers, { activeTool: () => 'course' });
  click(0);
  expect(handlers.goTo).toHaveBeenLastCalledWith(expect.anything(), false);
});

test('opening a picker cancels a plot click or pan even when the pointer is released after closing', function () {
  const input = bindInput();
  const initialCamera = input.camera();
  function pointer(type: string, button: number, clientX: number): void {
    input.canvas.dispatchEvent(Object.assign(new Event(type), { button, clientX, clientY: 50, pointerId: 1 }));
  }
  pointer('pointerdown', 0, 40);
  input.cancelPlotGesture();
  pointer('pointerup', 0, 40);
  expect(input.handlers.select).not.toHaveBeenCalled();
  pointer('pointerdown', 2, 40);
  input.cancelPlotGesture();
  pointer('pointerup', 2, 40);
  expect(input.handlers.goTo).not.toHaveBeenCalled();
  // Changing the selected plot contact also ends any held SALVO immediately.
  input.handlers.select.mockImplementationOnce(input.cancelPlotGesture);
  pointer('pointerdown', 0, 40);
  pointer('pointerup', 0, 40);
  expect(input.handlers.select).toHaveBeenCalledOnce();
  pointer('pointerdown', 2, 40);
  input.cancelPlotGesture();
  pointer('pointermove', 2, 44);
  pointer('pointerup', 2, 44);
  expect(input.camera()).toBe(initialCamera);
});

test('station shortcuts only act on available controls and leave hidden plot panning alone', () => {
  const { handlers, press } = bindInput((key) => key === '1');
  expect(press('KeyC', 'c')).toBe(false);
  expect(press('KeyR', 'r')).toBe(false);
  expect(press('KeyN', 'n')).toBe(false);
  expect(press('ArrowRight', 'ArrowRight')).toBe(false);
  expect(press('Digit1', '1')).toBe(true);
  expect(press('Digit0', '0')).toBe(false);
  expect(handlers.toggleSpectrumHistory).not.toHaveBeenCalled();
  expect(handlers.coast).not.toHaveBeenCalled();
  expect(handlers.toggleRadar).not.toHaveBeenCalled();
  expect(handlers.fireTube).toHaveBeenCalledWith(0);
});

test('a shortcut that acts clicks like its button; an unavailable key or a held pan does not', () => {
  const { press, release, document } = bindInput((key) => key !== 'c');
  const clicks = vi.fn();
  document.addEventListener('bridge-key', clicks);
  press('KeyR', 'r');
  expect(clicks).toHaveBeenCalledOnce();
  press('KeyC', 'c');
  press('ArrowRight', 'ArrowRight');
  press('KeyR', 'r', { repeat: true });
  expect(clicks).toHaveBeenCalledOnce();
  press('Space', ' ');
  press('Space', ' ', { repeat: true });
  release('Space', ' ');
  expect(clicks).toHaveBeenCalledTimes(2);
});

test.each([
  [false, false, true], [true, false, true], [false, true, true], [true, true, false],
])('R switches both radar sets together from search %s and fire control %s', (on, fireControlOn, next) => {
  expect(radarSwitchOrders({ on, fireControlOn })).toEqual([
    { kind: 'radar', on: next }, { kind: 'fireControl', on: next },
  ]);
});

test('map zoom accepts the main keyboard, local plus key and numeric keypad', () => {
  const { handlers, press } = bindInput();
  for (const [code, key] of [['Equal', '='], ['Equal', '+'], ['BracketRight', '+'], ['NumpadAdd', '+'], ['NumpadEqual', '=']]) {
    expect(press(code, key, { shiftKey: key === '+' })).toBe(true);
  }
  expect(press('Minus', '-')).toBe(true);
  expect(press('NumpadSubtract', '-')).toBe(true);
  expect(press('', '=')).toBe(true);
  expect(press('', '−')).toBe(true);
  expect(handlers.zoom.mock.calls.flat()).toEqual(['in', 'in', 'in', 'in', 'in', 'out', 'out', 'in', 'out']);
});

test('HUD and keyboard share canonical command keys; unknown keys leave the event alone', () => {
  const { handlers, press } = bindInput();
  const commands = commandBindings(handlers);
  expect([...commands.keys()].sort()).toEqual(['+', '-', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', ';', 'b', 'c', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 'space', 't', 'u', 'v', 'x', 'y', 'z']);
  commands.get('0')!();
  expect(press('Digit0', 'à')).toBe(true);
  expect(press('Numpad0', '0')).toBe(true);
  expect(handlers.toggleSpectrumHistory).toHaveBeenCalledTimes(3);
  expect(handlers.fireTube).not.toHaveBeenCalled();
  expect(handlers.clearTool).not.toHaveBeenCalled();
  commands.get('space')!();
  expect(handlers.startSalvo).toHaveBeenCalledOnce();
  expect(handlers.endSalvo).toHaveBeenCalledOnce();
  commands.get('h')!();
  press('KeyH', 'р');
  expect(handlers.stop).toHaveBeenCalledTimes(2);
  // Q: COAST, on any layout.
  press('KeyQ', 'й');
  expect(handlers.coast).toHaveBeenCalledOnce();
  expect(press('KeyL', 'l')).toBe(true);
  expect(press('KeyL', 'д')).toBe(true);
  expect(handlers.toggleVesselFilter).toHaveBeenCalledTimes(2);
  // ;: PURSUE, on any layout (the key carries Ж on a Russian one).
  expect(press('Semicolon', 'ж')).toBe(true);
  expect(handlers.pursue).toHaveBeenCalledOnce();
  expect(press('KeyU', 'г')).toBe(true);
  expect(handlers.openSimulationStep).toHaveBeenCalledOnce();
  expect(commands.get('constructor')).toBeUndefined();
  expect(press('', 'constructor')).toBe(false);
});

test('HUD buttons and physical M/B/P/I open pickers; physical sensor and EW keys work on another layout', function () {
  const { handlers, press } = bindInput();
  const commands = commandBindings(handlers);
  for (const [code, glyph] of [['KeyR', 'к'], ['KeyF', 'а'], ['KeyN', 'т'], ['KeyX', 'ч'], ['KeyJ', 'о'], ['KeyG', 'п'], ['KeyZ', 'я']]) {
    expect(press(code, glyph)).toBe(true);
  }
  for (const handler of [handlers.toggleRadar, handlers.nextChannel, handlers.toggleMti, handlers.toggleTransponder,
    handlers.toggleJammer, handlers.startDrfm, handlers.dropChaff]) {
    expect(handler).toHaveBeenCalledOnce();
  }
  commands.get('m')!();
  commands.get('b')!();
  commands.get('p')!();
  commands.get('i')!();
  expect(press('KeyM', 'ь')).toBe(true);
  expect(press('KeyB', 'и')).toBe(true);
  expect(press('KeyP', 'з')).toBe(true);
  expect(press('KeyI', 'ш')).toBe(true);
  expect(handlers.openModels).toHaveBeenCalledTimes(2);
  expect(handlers.openMass).toHaveBeenCalledTimes(2);
  expect(handlers.openPilots).toHaveBeenCalledTimes(2);
  expect(handlers.openIntegration).toHaveBeenCalledTimes(2);
});

test('N and its HUD button toggle MTI once per press', () => {
  const { handlers, keyboard, press } = bindInput();
  commandBindings(handlers).get('n')!();
  expect(press('KeyN', 'т')).toBe(true);
  expect(press('KeyN', 'т', { repeat: true })).toBe(false);
  const event = Object.assign(new Event('keydown', { cancelable: true }), { code: 'KeyN', key: 'n' });
  Object.defineProperty(event, 'target', { value: { closest: (s: string) => s.includes('form') ? {} : null } });
  keyboard.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
  expect(handlers.toggleMti).toHaveBeenCalledTimes(2);
  expect(handlers.toggleRadar).not.toHaveBeenCalled();
});

function bindRunOverlay() {
  const keyboard = new EventTarget();
  const panel = { hidden: false, setAttribute() {}, querySelector: () => new EventTarget() };
  vi.stubGlobal('window', keyboard);
  vi.stubGlobal('document', { createElement: () => panel });
  const newRun = vi.fn();
  createRunOverlay({ append() {} } as HTMLElement, newRun);
  return { ...bindInput(undefined, keyboard), panel, newRun };
}

test.each([['KeyN', 'n'], ['KeyN', 'т'], ['', 'N']])('NEW RUN takes %s (%s) from MTI only on the loss screen', (code, key) => {
  const { handlers, panel, press, newRun } = bindRunOverlay();
  expect(press(code, key)).toBe(true);
  expect(handlers.toggleMti).toHaveBeenCalledOnce();
  expect(newRun).not.toHaveBeenCalled();
  panel.hidden = false;
  expect(press(code, key)).toBe(true);
  expect(newRun).toHaveBeenCalledOnce();
  expect(handlers.toggleMti).toHaveBeenCalledOnce();
});

test('NEW RUN ignores modified, repeated, composing and already handled N presses', () => {
  const { keyboard, panel, press, newRun } = bindRunOverlay();
  panel.hidden = false;
  for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey', 'repeat', 'isComposing']) {
    press('KeyN', 'n', { [modifier]: true });
  }
  const event = Object.assign(new Event('keydown', { cancelable: true }), { code: 'KeyN', key: 'n' });
  event.preventDefault();
  keyboard.dispatchEvent(event);
  expect(newRun).not.toHaveBeenCalled();
});

test('all flight and camera shortcuts keep their physical keys on another layout', () => {
  const { handlers, press } = bindInput();
  for (const [code, key] of [
    ['Digit1', '&'], ['Digit2', 'é'], ['KeyC', 'с'],
    ['KeyH', 'р'], ['KeyV', 'м'], ['KeyM', 'ь'], ['KeyK', 'л'],
  ]) expect(press(code, key)).toBe(true);
  // The digits fire tubes by their physical keys.
  expect(press('Numpad3', '3')).toBe(true);
  expect(handlers.fireTube.mock.calls.flat()).toEqual([0, 1, 2]);
  expect(handlers.courseTool).toHaveBeenCalledOnce();
  expect(handlers.stop).toHaveBeenCalledOnce();
  expect(handlers.recenter).toHaveBeenCalledOnce();
  expect(handlers.openModels).toHaveBeenCalledOnce();
  expect(handlers.toggleCourse).toHaveBeenCalledOnce();
});

test('browser modifier shortcuts and repeated keydown leave game actions untouched', () => {
  const { handlers, press } = bindInput();
  for (const modifiers of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { repeat: true }]) {
    expect(press('Equal', '+', modifiers)).toBe(false);
    expect(press('Space', ' ', modifiers)).toBe(false);
    expect(press('Digit2', '2', modifiers)).toBe(false);
    expect(press('KeyL', 'д', modifiers)).toBe(false);
  }
  expect(handlers.zoom).not.toHaveBeenCalled();
  expect(handlers.stop).not.toHaveBeenCalled();
  expect(handlers.fireTube).not.toHaveBeenCalled();
  expect(handlers.toggleVesselFilter).not.toHaveBeenCalled();
});

test('Space starts once and releases even when focus moves before keyup', () => {
  const input = bindInput();
  expect(input.press('Space', ' ')).toBe(true);
  input.press('Space', ' ', { repeat: true });
  expect(input.handlers.startSalvo).toHaveBeenCalledOnce();
  expect(input.heldClass.has('is-held')).toBe(true);
  input.release('Space', ' ');
  expect(input.handlers.endSalvo).toHaveBeenCalledOnce();
  expect(input.heldClass.has('is-held')).toBe(false);
  expect(input.handlers.stop).not.toHaveBeenCalled();
});

test('SALVO respects text fields and native Space on other focused buttons', () => {
  const input = bindInput();
  function spaceAt(target: object) {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { code: 'Space', key: ' ' });
    Object.defineProperty(event, 'target', { value: target });
    input.keyboard.dispatchEvent(event);
    return event.defaultPrevented;
  }
  expect(spaceAt({ isContentEditable: true })).toBe(false);
  expect(spaceAt({ closest: (s: string) => s.includes('input') ? {} : null })).toBe(false);
  expect(spaceAt({ closest: (s: string) => s === 'button' ? {} : null })).toBe(false);
  expect(input.handlers.startSalvo).not.toHaveBeenCalled();
  expect(spaceAt(input.button)).toBe(true);
  input.release('Space', ' ');
  expect(input.handlers.startSalvo).toHaveBeenCalledOnce();
  expect(input.handlers.endSalvo).toHaveBeenCalledOnce();
});

test('a list opened by the pointer gives the keyboard back, one reached by Tab keeps it', () => {
  const input = bindInput();
  let open = false;
  const list = { closest: (s: string): object | null => s.includes('select') ? list : null, matches: () => open, blur: vi.fn() };
  function at(type: string, props: object = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), props);
    Object.defineProperty(event, 'target', { value: list });
    input.keyboard.dispatchEvent(event);
  }
  const stop = () => at('keydown', { code: 'KeyH', key: 'h' });
  const use = () => { at('pointerdown', { button: 0 }); at('focusin'); };

  use();
  at('change');
  expect(list.blur).toHaveBeenCalledOnce();

  // Open: the key belongs to the choices. Closed without a choice: it belongs to the bridge.
  use();
  open = true;
  stop();
  expect(input.handlers.stop).not.toHaveBeenCalled();
  open = false;
  stop();
  expect(input.handlers.stop).toHaveBeenCalledOnce();
  expect(list.blur).toHaveBeenCalledTimes(2);

  input.press('Tab', 'Tab');
  at('focusin');
  stop();
  at('change');
  expect(input.handlers.stop).toHaveBeenCalledOnce();
  expect(list.blur).toHaveBeenCalledTimes(2);
});

test.each(['NAV', 'WPN'])('%s uses the visible SALVO after a pointer click and preserves native keyboard focus', station => {
  const input = bindInput();
  input.button.hidden = station !== 'NAV';
  input.weapon.hidden = station !== 'WPN';
  const visible = station === 'NAV' ? input.button : input.weapon;
  const hidden = station === 'NAV' ? input.weapon : input.button;
  hidden.disabled = true;
  const radar = { closest: (s: string): object | null => s === 'button' ? radar : null };
  function at(type: string, target: object, props: object = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), props);
    Object.defineProperty(event, 'target', { value: target });
    input.keyboard.dispatchEvent(event);
    return event.defaultPrevented;
  }
  const space = (target: object) => at('keydown', target, { code: 'Space', key: ' ' });
  at('pointerdown', radar, { button: 0 });
  at('focusin', radar);
  expect(space(radar)).toBe(true);
  expect(visible.heldClass.has('is-held')).toBe(true);
  expect(hidden.heldClass.has('is-held')).toBe(false);
  input.release('Space', ' ');
  expect(visible.heldClass.has('is-held')).toBe(false);
  expect(input.handlers.startSalvo).toHaveBeenCalledOnce();
  hidden.disabled = false;
  visible.disabled = true;
  expect(space(radar)).toBe(true);
  expect(input.handlers.startSalvo).toHaveBeenCalledOnce();
  visible.disabled = false;
  input.press('Tab', 'Tab');
  expect(space(radar)).toBe(false);
  const formButton = { closest: (s: string): object | null => s === 'button' || s.includes('form') ? formButton : null };
  at('pointerdown', formButton, { button: 0 });
  at('focusin', formButton);
  expect(space(formButton)).toBe(false);
  expect(input.handlers.startSalvo).toHaveBeenCalledOnce();
  expect(space(visible)).toBe(true);
  input.release('Space', ' ');
  expect(input.handlers.startSalvo).toHaveBeenCalledTimes(2);
  expect(input.handlers.endSalvo).toHaveBeenCalledTimes(2);
});

test('pointer SALVO captures the primary pointer and a completed tap has no second click action', () => {
  const input = bindInput();
  input.button.addEventListener('click', commandBindings(input.handlers).get('space')!);
  const pointer = (target: EventTarget, type: string, id: number) => target.dispatchEvent(
    Object.assign(new Event(type, { cancelable: true }), { button: 0, buttons: type === 'pointerdown' ? 1 : 0,
      pointerId: id, isPrimary: true }),
  );
  pointer(input.button, 'pointerdown', 8);
  expect(input.button.setPointerCapture).toHaveBeenCalledWith(8);
  input.button.dispatchEvent(Object.assign(new Event('click', { cancelable: true }), { detail: 0 }));
  pointer(input.keyboard, 'pointerup', 99);
  expect(input.handlers.endSalvo).not.toHaveBeenCalled();
  pointer(input.keyboard, 'pointerup', 8);
  input.button.dispatchEvent(Object.assign(new Event('click', { cancelable: true }), { detail: 1 }));
  expect(input.handlers.startSalvo).toHaveBeenCalledOnce();
  expect(input.handlers.endSalvo).toHaveBeenCalledOnce();
  input.button.dispatchEvent(Object.assign(new Event('click', { cancelable: true }), { detail: 0 }));
  expect(input.handlers.startSalvo).toHaveBeenCalledTimes(2);
  expect(input.handlers.endSalvo).toHaveBeenCalledTimes(2);
  pointer(input.button, 'pointerdown', 9);
  input.keyboard.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 9, buttons: 2 }));
  expect(input.handlers.endSalvo).toHaveBeenCalledTimes(3);
  input.button.dispatchEvent(Object.assign(new Event('click', { cancelable: true }), { detail: 0, pointerType: 'mouse' }));
  expect(input.handlers.startSalvo).toHaveBeenCalledTimes(3);
});

test('disabled controls, blur, hiding, Tab and context changes never leave a SALVO running', () => {
  const input = bindInput();
  input.button.disabled = true;
  input.press('Space', ' ');
  expect(input.handlers.startSalvo).not.toHaveBeenCalled();
  input.button.disabled = false;
  const hide = () => {
    input.document.hidden = true;
    input.document.dispatchEvent(new Event('visibilitychange'));
    input.document.hidden = false;
  };
  for (const cancel of [() => input.keyboard.dispatchEvent(new Event('blur')), hide,
    () => input.press('Tab', 'Tab'), input.cancelPlotGesture]) {
    input.press('Space', ' ');
    cancel();
    expect(input.heldClass.has('is-held')).toBe(false);
    input.press('Space', ' ', { repeat: true });
    input.release('Space', ' ');
  }
  expect(input.handlers.startSalvo).toHaveBeenCalledTimes(4);
  expect(input.handlers.endSalvo).toHaveBeenCalledTimes(4);
  for (const type of ['pointercancel', 'lostpointercapture']) {
    input.button.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 0, pointerId: 4, isPrimary: true }));
    input.button.dispatchEvent(Object.assign(new Event(type), { pointerId: 4 }));
    expect(input.heldClass.has('is-held')).toBe(false);
  }
  expect(input.handlers.endSalvo).toHaveBeenCalledTimes(6);
});

test('wheel zoom anchors at the pointer and leaves browser zoom gestures alone', () => {
  const input = bindInput();
  const wheel = (ctrlKey: boolean) => {
    const event = Object.assign(new Event('wheel', { cancelable: true }), { clientX: 620, clientY: 310, deltaY: -100, ctrlKey });
    input.canvas.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(wheel(false)).toBe(true);
  // The wheel steps to the next round plot width, anchored at the pointer.
  const zoomed = input.camera().kmPerPx;
  expect(zoomed).toBeLessThan(1);
  expect(Number.isInteger(Math.round(zoomed * input.camera().widthPx * 1e6) / 1e6)).toBe(true);
  expect(wheel(true)).toBe(false);
  expect(input.camera().kmPerPx).toBe(zoomed);
});

test('arrows and WASD pan while held, on any layout; releasing stops the pan', async () => {
  const { panDirection } = await import('../src/input/input');
  const { press } = bindInput();
  const keyboard = (globalThis as unknown as { window: EventTarget }).window;
  const release = (code: string) => keyboard.dispatchEvent(Object.assign(new Event('keyup'), { code }));
  expect(press('KeyW', 'ц')).toBe(true);
  expect(press('ArrowLeft', 'ArrowLeft')).toBe(true);
  expect(panDirection()).toEqual(vec(-1, 1));
  release('KeyW');
  release('ArrowLeft');
  expect(panDirection()).toEqual(vec(0, 0));
  expect(press('KeyD', 'в')).toBe(true);
  expect(panDirection()).toEqual(vec(1, 0));
  release('KeyD');
});

test('R can silence the remaining transmitter with one set or the CMS offline', () => {
  for (const radar of [
    { available: true, fireControlAvailable: false, on: true, fireControlOn: false },
    { available: false, fireControlAvailable: true, on: false, fireControlOn: true },
    { available: false, fireControlAvailable: false, on: true, fireControlOn: false },
  ]) {
    expect(radarSwitchOrders(radar)).toEqual([{ kind: 'radar', on: false }, { kind: 'fireControl', on: false }]);
  }
});
