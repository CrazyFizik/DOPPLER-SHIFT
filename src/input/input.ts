import { createWheelSteps, screenToWorld, wheelStep, type Camera, type ZoomDirection } from '../render/camera';
import { vec, type Vec2 } from '../sim/vec';

export interface InputHandlers {
  /** Right click: fly to p. Shift + right click (append): add p to the route. */
  goTo(p: Vec2, append: boolean, tryPursuit?: boolean): void;
  /** Left click: select the contact under the pointer, or clear the selection. */
  select(p: Vec2): void;
  /** M/B/P/I/U open dynamics, mass law, pilot, integration and simulation step settings. */
  openModels(): void;
  openMass(): void;
  openPilots(): void;
  openIntegration(): void;
  openSimulationStep(): void;
  /** K: KEEP — keep course past the last route point, or stop on it. */
  toggleCourse(): void;
  /** Q: COAST — cut the drive, stop the rotation and drift on. */
  coast(): void;
  /** T: PLOT — while active, each click on the plot adds a waypoint (for a touchpad: no right button). */
  plotTool(): void;
  /** C: COURSE — the next click on the plot sets the destination. */
  courseTool(): void;
  /** ;: edit the hold range. A right-click on a ranged contact starts pursuit immediately. */
  pursue(): void;
  /** The plot tool in use, if any. */
  activeTool(): 'plot' | 'course' | null;
  clearTool(): void;
  stop(): void;
  /** R operates the search and fire-control radars together. */
  toggleRadar(): void;
  nextChannel(): void;
  toggleMti(): void;
  toggleTransponder(): void;
  toggleJammer(): void;
  startDrfm(): void;
  dropChaff(): void;
  clearMemory(): void;
  /** Space or the FIRE button: press starts the action and release ends it. */
  startSalvo(): void;
  endSalvo(): void;
  recenter(): void;
  zoom(direction: ZoomDirection): void;
  /** 1–9: fire that torpedo tube. */
  fireTube(index: number): void;
  /** O: MARKS — guide lines from our ship to the task marks and the base. */
  toggleGuides(): void;
  /** Developer truth overlay on the NAV plot (dev builds and `?dev` only). */
  toggleTruth(): void;
  /** 0: alternate between the live spectrum and the selected contact's best saved frame. */
  toggleSpectrumHistory(): void;
  /** L: vessels only, hiding firmly identified rocks, debris and decoys from the contact list. */
  toggleVesselFilter(): void;
}

/** Held keys that pan the plot: arrows and WASD, as (x, y) directions on the screen, y up. */
const PAN_KEYS: ReadonlyMap<string, readonly [number, number]> = new Map([
  ['ArrowUp', [0, 1]], ['KeyW', [0, 1]], ['ArrowDown', [0, -1]], ['KeyS', [0, -1]],
  ['ArrowLeft', [-1, 0]], ['KeyA', [-1, 0]], ['ArrowRight', [1, 0]], ['KeyD', [1, 0]],
]);
const heldPan = new Set<string>();

/** Where the held pan keys point, each component −1, 0 or 1. The frame loop moves the camera. */
export function panDirection(): Vec2 {
  let x = 0;
  let y = 0;
  for (const code of heldPan) {
    const [dx, dy] = PAN_KEYS.get(code)!;
    x += dx;
    y += dy;
  }
  return vec(Math.sign(x), Math.sign(y));
}

/** Pixels a left button may move and still count as a click. */
const CLICK_SLOP_PX = 4;

/** Physical positions and alternate glyphs for the shortcuts printed on the HUD. */
const SHORTCUT_ALIASES = new Map([
  ['Digit0', '0'], ['Numpad0', '0'],
  ['Digit1', '1'], ['Digit2', '2'], ['Digit3', '3'], ['Digit4', '4'], ['Digit5', '5'], ['Digit6', '6'], ['Digit7', '7'], ['Digit8', '8'], ['Digit9', '9'],
  ['Numpad1', '1'], ['Numpad2', '2'], ['Numpad3', '3'], ['Numpad4', '4'], ['Numpad5', '5'], ['Numpad6', '6'], ['Numpad7', '7'], ['Numpad8', '8'], ['Numpad9', '9'],
  ['KeyC', 'c'], ['KeyH', 'h'], ['Space', 'space'], [' ', 'space'], ['KeyV', 'v'], ['KeyM', 'm'], ['KeyB', 'b'], ['KeyP', 'p'], ['KeyI', 'i'], ['KeyK', 'k'], ['KeyR', 'r'], ['KeyX', 'x'],
  ['KeyJ', 'j'], ['KeyG', 'g'], ['KeyZ', 'z'], ['KeyF', 'f'], ['KeyN', 'n'], ['KeyL', 'l'], ['KeyE', 'e'], ['KeyT', 't'], ['KeyO', 'o'], ['KeyU', 'u'], ['KeyY', 'y'], ['KeyQ', 'q'], ['Semicolon', ';'],
  ['Equal', '+'], ['Minus', '-'], ['NumpadAdd', '+'], ['NumpadEqual', '+'], ['NumpadSubtract', '-'],
  ['=', '+'], ['−', '-'],
]);

/** Keys that leave a plot tool active: the tools themselves and the view controls. */
const TOOL_KEEPERS: ReadonlySet<string> = new Set(['t', 'c', '+', '-', 'v', 'o', 'y', '0']);

/** A HUD button and its shortcut issue the same discrete command. */
export function commandBindings(h: InputHandlers): ReadonlyMap<string, () => void> {
  const commands = new Map<string, () => void>([
    ['c', () => h.courseTool()],
    ['t', () => h.plotTool()],
    ['h', h.stop],
    ['q', () => h.coast()],
    [';', () => h.pursue()],
    ['space', () => { h.startSalvo(); h.endSalvo(); }],
    ['v', () => h.recenter()],
    ['o', () => h.toggleGuides()],
    ['y', () => h.toggleTruth()],
    ['0', () => h.toggleSpectrumHistory()],
    ['l', () => h.toggleVesselFilter()],
    ['m', h.openModels],
    ['b', h.openMass],
    ['p', h.openPilots],
    ['i', h.openIntegration],
    ['u', h.openSimulationStep],
    ['k', () => h.toggleCourse()],
    ['r', () => h.toggleRadar()],
    ['f', () => h.nextChannel()],
    ['n', () => h.toggleMti()],
    ['x', () => h.toggleTransponder()],
    ['j', () => h.toggleJammer()],
    ['g', () => h.startDrfm()],
    ['z', () => h.dropChaff()],
    ['e', () => h.clearMemory()],
    ['+', () => h.zoom('in')],
    ['-', () => h.zoom('out')],
  ]);
  // Digits 1–9 address tubes. Zero belongs to the spectrum.
  for (let tube = 0; tube < 9; tube++) commands.set(String(tube + 1), () => h.fireTube(tube));
  // Any other key or button ends a plot tool; the view keys do not, so the chart can move while plotting.
  for (const [key, command] of commands) {
    if (TOOL_KEEPERS.has(key)) continue;
    commands.set(key, () => {
      h.clearTool();
      command();
    });
  }
  return commands;
}

export function attachInput(
  canvas: HTMLCanvasElement,
  getCam: () => Camera,
  setCam: (c: Camera) => void,
  h: InputHandlers,
  shortcutAvailable: (key: string) => boolean = () => true,
  ...salvoButtons: HTMLButtonElement[]
): () => void {
  const commands = commandBindings(h);
  // One gesture at a time. Left click selects (or, with PLOT or COURSE, navigates), right click
  // navigates (a press that moves farther than the slop is no click); any button drags the map.
  // Arrows and WASD pan too.
  // A right-button drag also pans. The click threshold keeps it separate from a course order.
  let gesture: { button: number; from: Vec2; last: Vec2; dragging: boolean } | null = null;

  const local = (e: MouseEvent): Vec2 => {
    const r = canvas.getBoundingClientRect();
    return vec(e.clientX - r.left, e.clientY - r.top);
  };

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
    if (e.button === 1) e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const p = local(e);
    gesture = { button: e.button, from: p, last: p, dragging: false };
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!gesture) return;
    const p = local(e);
    if (!gesture.dragging && Math.hypot(p.x - gesture.from.x, p.y - gesture.from.y) <= CLICK_SLOP_PX) return;
    gesture.dragging = true;
    // Any button drags the chart: a touchpad has only the left one.
    if (p.x === gesture.last.x && p.y === gesture.last.y) return;
    const cam = getCam();
    setCam({
      ...cam,
      followOffset: null,
      center: {
        x: cam.center.x - (p.x - gesture.last.x) * cam.kmPerPx,
        y: cam.center.y + (p.y - gesture.last.y) * cam.kmPerPx,
      },
    });
    gesture.last = p;
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!gesture || e.button !== gesture.button) return;
    const p = local(e);
    const click = !gesture.dragging && Math.hypot(p.x - gesture.from.x, p.y - gesture.from.y) <= CLICK_SLOP_PX;
    gesture = null;
    const tool = h.activeTool();
    if (click && e.button === 0 && tool === 'course') {
      h.goTo(screenToWorld(getCam(), p), false);
      h.clearTool();
    } else if (click && e.button === 0 && tool === 'plot') {
      h.goTo(screenToWorld(getCam(), p), true);
    } else if (click && e.button === 0) h.select(screenToWorld(getCam(), p));
    else if (click && e.button === 2) h.goTo(screenToWorld(getCam(), p), e.shiftKey, !e.shiftKey);
  });

  function cancelPlotGesture(): void {
    gesture = null;
  }
  canvas.addEventListener('pointercancel', cancelPlotGesture);
  canvas.addEventListener('lostpointercapture', cancelPlotGesture);

  const wheelSteps = createWheelSteps();
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.deltaY === 0) return;
      e.preventDefault();
      const step = wheelSteps(e);
      if (step !== 0) setCam(wheelStep(getCam(), step > 0 ? 'out' : 'in', local(e)));
    },
    { passive: false },
  );

  // A pointer and the keyboard cannot start overlapping holds. Only the initiating release ends one.
  let salvoSource: number | 'keyboard' | null = null;
  let heldButton: HTMLButtonElement | undefined;
  function beginSalvo(source: number | 'keyboard', button?: HTMLButtonElement): boolean {
    if (salvoSource !== null || button?.disabled || !shortcutAvailable('space')) return false;
    salvoSource = source;
    heldButton = button;
    heldButton?.classList.add('is-held');
    h.startSalvo();
    return true;
  }
  function endSalvo(): void {
    if (salvoSource === null) return;
    salvoSource = null;
    heldButton?.classList.remove('is-held');
    heldButton = undefined;
    h.endSalvo();
  }
  function releasePointer(event: PointerEvent): void {
    if (salvoSource === event.pointerId) endSalvo();
  }
  for (const salvoButton of salvoButtons) {
    salvoButton.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.isPrimary || salvoButton.closest('[hidden]') || !beginSalvo(event.pointerId, salvoButton)) return;
      salvoButton.setPointerCapture(event.pointerId);
    });
    salvoButton.addEventListener('pointercancel', releasePointer);
    salvoButton.addEventListener('lostpointercapture', releasePointer);
    // Browser pointer clicks follow the already handled down/up pair. Keyboard Enter, assistive
    // technology and .click() use the ordinary zero-detail activation supplied by bindButtons.
    salvoButton.addEventListener('click', event => {
      const pointerClick = 'pointerType' in event && Boolean(event.pointerType);
      if (!pointerClick && !event.detail && salvoSource === null && !salvoButton.disabled
        && !salvoButton.closest('[hidden]') && shortcutAvailable('space')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }
  window.addEventListener('pointerup', releasePointer, true);
  window.addEventListener('pointercancel', releasePointer, true);
  window.addEventListener('pointermove', event => {
    if (!(event.buttons & 1)) releasePointer(event);
  }, true);
  function cancelInput(): void {
    cancelPlotGesture();
    endSalvo();
    heldPan.clear();
  }
  function isSpace(event: KeyboardEvent): boolean {
    return event.code === 'Space' || event.key === ' ';
  }
  // Clicking a bridge control leaves DOM focus there. Space still runs the game shortcut.
  // A button reached by Tab or programmatic focus keeps its normal keyboard activation.
  let pointerFocusedButton: HTMLButtonElement | null = null;
  // A list keeps the focus after a choice too, and with it every key of the bridge. One opened by the pointer gives
  // the keyboard back. One reached by Tab keeps it for its own arrows.
  let pointerFocusedList: HTMLSelectElement | null = null;
  window.addEventListener('pointerdown', event => {
    const target = event.target as Element | null;
    pointerFocusedButton = event.button === 0 ? target?.closest?.('button') ?? null : null;
    pointerFocusedList = event.button === 0 ? target?.closest?.('select') ?? null : null;
  }, true);
  window.addEventListener('change', event => {
    if (pointerFocusedList && event.target === pointerFocusedList) releaseList();
  });
  function releaseList(): void {
    pointerFocusedList?.blur();
    pointerFocusedList = null;
  }
  /** Its choices are on the screen and wait for a key. Older browsers cannot tell: there a choice alone frees the keys. */
  function listOpen(list: HTMLSelectElement): boolean {
    try {
      return list.matches(':open');
    } catch {
      return true;
    }
  }
  window.addEventListener('keyup', (e) => {
    if (isSpace(e) && salvoSource === 'keyboard') {
      endSalvo();
      e.preventDefault();
    }
    heldPan.delete(e.code);
  }, true);
  window.addEventListener('blur', cancelInput);
  window.addEventListener('focusin', event => {
    if (event.target !== pointerFocusedButton) pointerFocusedButton = null;
    if (event.target !== pointerFocusedList) pointerFocusedList = null;
    if (event.target !== heldButton) endSalvo();
  });
  const page = canvas.ownerDocument;
  /** A shortcut key pressed its button: the bridge clicks as for a pointer press (audio/combatSounds.ts). */
  function announceKey(): void {
    page?.dispatchEvent(new CustomEvent('bridge-key'));
  }
  page?.addEventListener('visibilitychange', () => {
    if (page.hidden) cancelInput();
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      pointerFocusedButton = null;
      pointerFocusedList = null;
      endSalvo();
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented) return;
    const target = e.target as HTMLElement | null;
    // Closed again without a choice: the list still has the focus and the captain is back at the bridge.
    if (pointerFocusedList && target === pointerFocusedList && !listOpen(pointerFocusedList)) releaseList();
    else if (target?.isContentEditable || target?.closest?.('form, dialog, [role="dialog"], select, input, textarea, [role="textbox"]')) return;
    if (isSpace(e)) {
      // NAV and WPN have separate controls. A disabled SALVO still owns Space after a pointer click.
      const salvoButton = salvoButtons.find(button => !button.closest('[hidden]'));
      if (salvoButtons.length && !salvoButton) return;
      const focusedButton = target?.closest?.('button');
      if (focusedButton && focusedButton !== salvoButton) {
        if (focusedButton !== pointerFocusedButton || !salvoButton) return;
        // Swallow native activation even when FIRE has no eligible contact.
        e.preventDefault();
      }
      if (salvoSource === 'keyboard') e.preventDefault();
      else if (!e.repeat && beginSalvo('keyboard', salvoButton)) {
        e.preventDefault();
        announceKey();
      }
      return;
    }
    if (PAN_KEYS.has(e.code)) {
      if (!shortcutAvailable('pan')) return;
      heldPan.add(e.code);
      e.preventDefault();
      return;
    }
    if (e.repeat) return;
    const key = SHORTCUT_ALIASES.get(e.code) ?? SHORTCUT_ALIASES.get(e.key) ?? e.key.toLowerCase();
    const command = commands.get(key);
    if (!command || !shortcutAvailable(key)) return;
    command();
    e.preventDefault();
    announceKey();
  });
  return cancelInput;
}
