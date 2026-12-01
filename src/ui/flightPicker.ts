export interface Choice<T> {
  value: T;
  label: string;
  shortcut: string;
}

export function openPicker<T>(launcher: HTMLElement, title: string, choices: Choice<T>[], current: T, select: (value: T) => void): void {
  const dialog = document.createElement('dialog');
  dialog.className = 'flight-picker';
  dialog.setAttribute('aria-labelledby', 'flight-picker-title');
  dialog.innerHTML = `<header><h2 id="flight-picker-title"></h2>
    <button type="button" aria-keyshortcuts="Escape">Close <kbd>Esc</kbd></button></header>
    <div class="flight-options"></div>`;
  dialog.querySelector('h2')!.textContent = title;
  const close = dialog.querySelector('button')!;
  close.addEventListener('click', function () { dialog.close(); });
  const list = dialog.querySelector('.flight-options')!;
  const buttons: HTMLButtonElement[] = [];
  let selectedIndex = 0;
  for (const choice of choices) {
    const index = buttons.length;
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-keyshortcuts', choice.shortcut);
    button.setAttribute('aria-pressed', String(choice.value === current));
    const key = document.createElement('kbd');
    key.setAttribute('aria-hidden', 'true');
    key.textContent = choice.shortcut;
    button.append(choice.label, key);
    if (choice.value === current) selectedIndex = index;
    button.addEventListener('click', function () {
      if (choice.value !== current) select(choice.value);
      dialog.close();
    });
    list.append(button);
    buttons.push(button);
  }
  function handleKey(event: KeyboardEvent): void {
    if (!dialog.open) return;
    event.stopPropagation();
    if (event.repeat) {
      event.preventDefault();
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return;
    if (event.key === 'Tab') {
      const last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === close) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        close.focus();
      }
      return;
    }
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      let next = index + 1;
      if (event.key === 'ArrowUp') next = index - 1;
      if (next < 0) next = buttons.length - 1;
      if (next >= buttons.length) next = 0;
      buttons[next].focus();
      event.preventDefault();
      return;
    }
    for (const [i, choice] of choices.entries()) {
      const key = choice.shortcut;
      if (event.key === key || event.code === 'Digit' + key || event.code === 'Numpad' + key) {
        event.preventDefault();
        buttons[i].click();
        return;
      }
    }
  }
  // Chrome can place focus on the document body when traversing a native dialog.
  document.addEventListener('keydown', handleKey);
  dialog.addEventListener('close', function () {
    document.removeEventListener('keydown', handleKey);
    dialog.remove();
    launcher.focus();
  });
  document.body.append(dialog);
  dialog.showModal();
  buttons[selectedIndex].focus();
}
