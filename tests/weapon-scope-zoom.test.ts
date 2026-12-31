import { expect, test, vi } from 'vitest';
import { TubeGlass } from '../src/render/TubeGlass';
import { createWeaponScope } from '../src/render/weaponScope';

function setUp() {
  function layerButton() {
    const attributes = new Map<string, string>();
    return Object.assign(new EventTarget(), { setAttribute: (k: string, v: string) => attributes.set(k, v),
      getAttribute: (k: string) => attributes.get(k) });
  }
  const range = Object.assign(new EventTarget(), { options: [500, 1000, 2500, 5000, 15000, 30000, 90000], selectedIndex: 3 });
  const zoomIn = Object.assign(new EventTarget(), { disabled: false });
  const zoomOut = Object.assign(new EventTarget(), { disabled: false });
  const echoes = layerButton();
  const vectors = layerButton();
  const canvas = Object.assign(new EventTarget(), { getContext: () => ({}) });
  const selectAt = vi.fn();
  const scope = createWeaponScope(canvas as unknown as HTMLCanvasElement, {
    range: range as unknown as HTMLSelectElement,
    zoomIn: zoomIn as unknown as HTMLButtonElement,
    zoomOut: zoomOut as unknown as HTMLButtonElement,
    echoes: echoes as unknown as HTMLButtonElement,
    vectors: vectors as unknown as HTMLButtonElement,
  }, new TubeGlass(), selectAt);
  function wheel(notches: number, modifiers: WheelEventInit = {}) {
    const event = Object.assign(new Event('wheel', { cancelable: true }), { deltaY: notches * 100, ...modifiers });
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return { range, zoomIn, zoomOut, echoes, vectors, scope, wheel, selectAt };
}

test('raw echoes and motion vectors start visible and can be toggled independently', () => {
  const { echoes, vectors, range, selectAt } = setUp();
  const states = () => [echoes, vectors].map(button => button.getAttribute('aria-pressed'));
  expect(states()).toEqual(['true', 'true']);
  echoes.dispatchEvent(new Event('click'));
  expect(states()).toEqual(['false', 'true']);
  vectors.dispatchEvent(new Event('click'));
  expect(states()).toEqual(['false', 'false']);
  echoes.dispatchEvent(new Event('click'));
  expect(states()).toEqual(['true', 'false']);
  expect(range.selectedIndex).toBe(3);
  expect(selectAt).not.toHaveBeenCalled();
});

test('the scope wheel and zoom command step the selected range and stop at its endpoints', () => {
  const { wheel, zoomIn, zoomOut, scope, range, selectAt } = setUp();
  expect(wheel(-1)).toBe(true);
  expect(range.options[range.selectedIndex]).toBe(2500);
  expect(wheel(-1)).toBe(true);
  expect(range.selectedIndex).toBe(1);
  // The buttons step through the zoom command the HUD binds them to, never by themselves: one press, one step.
  zoomIn.dispatchEvent(new Event('click'));
  expect(range.selectedIndex).toBe(1);
  scope.zoom('in');
  expect(range.selectedIndex).toBe(0);
  expect(zoomIn.disabled).toBe(true);
  expect(zoomOut.disabled).toBe(false);
  scope.zoom('in');
  expect(range.selectedIndex).toBe(0);

  range.selectedIndex = range.options.length - 2;
  range.dispatchEvent(new Event('change'));
  expect(zoomIn.disabled).toBe(false);
  scope.zoom('out');
  expect(range.options[range.selectedIndex]).toBe(90000);
  expect(zoomOut.disabled).toBe(true);
  expect(wheel(1)).toBe(true);
  expect(range.options[range.selectedIndex]).toBe(90000);
  scope.zoom('in');
  expect(range.options[range.selectedIndex]).toBe(30000);
  expect(zoomOut.disabled).toBe(false);
  expect(selectAt).not.toHaveBeenCalled();
});

test('modified wheel gestures and horizontal scrolling leave the range and native event alone', () => {
  const { wheel, range } = setUp();
  for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
    expect(wheel(-5, modifiers)).toBe(false);
  }
  expect(wheel(0, { deltaX: 30 })).toBe(false);
  expect(range.options[range.selectedIndex]).toBe(5000);
});
