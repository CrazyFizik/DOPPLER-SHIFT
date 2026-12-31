import { afterEach, expect, test, vi } from 'vitest';
import { eTrackMode, eTrackStatus } from '../src/sim/sensors/enums';
import type { ShipView, TrackView } from '../src/sim/ship/view';
import { canPursue } from '../src/game/contactSelection';
import { PursuitRange } from '../src/ui/PursuitRange';

afterEach(() => vi.unstubAllGlobals());

test('PURSUE needs the selected live track and a position, including a coasting fix', () => {
  const selected = { kind: 'track', number: 3, reference: 8 } as const;
  const track = { number: 3, reference: 8, pos: { x: 1, y: 0 }, status: eTrackStatus.Confirmed } as TrackView;
  const view = { tracks: [track] } as unknown as ShipView;
  expect(canPursue(view, selected)).toBe(true);
  expect(canPursue(view, { kind: 'track', number: 3 })).toBe(true);
  expect(canPursue(view, { ...selected, reference: 7 })).toBe(false);
  expect(canPursue(view, { kind: 'base', number: 3 })).toBe(false);
  expect(canPursue(view, null)).toBe(false);
  expect(canPursue({ ...view, tracks: [{ ...track, status: eTrackStatus.Coasting }] }, selected)).toBe(true);
  expect(canPursue({ ...view, tracks: [{ ...track, status: eTrackStatus.Coasting, mode: eTrackMode.Datum }] }, selected)).toBe(false);
  expect(canPursue({ ...view, tracks: [{ ...track, status: eTrackStatus.Lost }] }, selected)).toBe(false);
  expect(canPursue({ ...view, tracks: [{ ...track, pos: null }] }, selected)).toBe(false);
});

function editor() {
  const elements = new Map<string, ReturnType<typeof control>[]>();
  const panel = { focus: vi.fn() };
  function control() {
    return Object.assign(new EventTarget(), {
      open: false, disabled: false, style: {}, value: '', textContent: '',
      append: vi.fn(), select: vi.fn(), setAttribute: vi.fn(), focus: vi.fn(),
      showModal() { this.open = true; },
      close() { this.open = false; },
      closest: (selector: string) => selector === '[role="tabpanel"]' ? panel : null,
      getBoundingClientRect: () => ({ left: 35, right: 140, top: 420, bottom: 450, width: 280, height: 150 }),
    });
  }
  vi.stubGlobal('document', {
    body: control(),
    createElement(tag: string) {
      const created = control();
      elements.set(tag, [...elements.get(tag) ?? [], created]);
      return created;
    },
  });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 800, innerHeight: 500 }));
  const range = new PursuitRange(control() as unknown as HTMLButtonElement);
  const [dialog] = elements.get('dialog')!;
  const [input] = elements.get('input')!;
  const [confirm, cancel] = elements.get('button')!;
  function key(key: string, target = input, modifiers = {}) {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ...modifiers });
    Object.defineProperty(event, 'target', { value: target });
    dialog.dispatchEvent(event);
    return event.defaultPrevented;
  }
  function type(value: string) {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    return range.Preview;
  }
  return { range, dialog, input, confirm, cancel, panel, key, type };
}

test('the draft previews whole kilometres and only an explicit valid order is sent', () => {
  const { range, input, confirm, type, key, panel } = editor();
  const order = vi.fn();
  range.Open(7, 8, 10.1, order);
  expect(range.Track).toBe(7);
  expect(range.Matches(7, undefined)).toBe(true);
  expect(range.Preview).toBe(11);
  expect(input.select).toHaveBeenCalledOnce();
  for (const invalid of ['', '10', '-11', '11.2', '1e3', '12a', '9007199254740992']) {
    expect(type(invalid)).toBeNull();
    expect(confirm.disabled).toBe(true);
    key('Enter');
    expect(order).not.toHaveBeenCalled();
  }
  expect(type('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
  expect(type('245')).toBe(245);
  expect(confirm.disabled).toBe(false);
  key('Enter', input, { isComposing: true });
  key('Enter', input, { ctrlKey: true });
  expect(order).not.toHaveBeenCalled();
  expect(key('Enter')).toBe(true);
  expect(order).toHaveBeenCalledExactlyOnceWith(245);
  expect(range.Preview).toBeNull();
  expect(range.Track).toBeNull();
  expect(panel.focus).toHaveBeenCalledOnce();
});

test('a draft belongs to the original observation even when LOCK transfers its number', () => {
  const { range } = editor();
  range.Open(7, 500, 75, vi.fn(), 412);
  expect(range.Matches(7, 412)).toBe(true);
  expect(range.Matches(7, 413)).toBe(false);
  expect(range.Matches(8, 412)).toBe(false);
  range.Close();
  expect(range.Matches(7, 412)).toBe(false);
});

test('Escape, Cancel and external close discard the draft and leave Space to NAV', () => {
  const { range, dialog, confirm, cancel, key, panel } = editor();
  const order = vi.fn();
  for (const close of [() => key('Escape'), () => cancel.dispatchEvent(new Event('click')), () => range.Close()]) {
    range.Open(9, 500, 30, order);
    close();
    expect(dialog.open).toBe(false);
    expect(range.Track).toBeNull();
    expect(order).not.toHaveBeenCalled();
  }
  expect(panel.focus).toHaveBeenCalledTimes(3);
  range.Open(4, 700, 30, order);
  confirm.dispatchEvent(new Event('click'));
  expect(order).toHaveBeenCalledExactlyOnceWith(700);
});

test('the keyboard stays inside the editor and a low launcher opens the draft above it', () => {
  const { range, dialog, input, cancel, key } = editor();
  const order = vi.fn();
  range.Open(3, 42, 5, order);
  expect(dialog.style).toMatchObject({ left: '35px', top: '262px' });
  expect(key('Tab', input, { shiftKey: true })).toBe(true);
  expect(cancel.focus).toHaveBeenCalledOnce();
  expect(key('Enter', cancel)).toBe(false);
  expect(order).not.toHaveBeenCalled();
  expect(key('Tab', cancel)).toBe(true);
  expect(input.focus).toHaveBeenCalledTimes(2);
  dialog.dispatchEvent(new Event('cancel'));
  expect(range.Track).toBeNull();
});
