/** Route pointer activation through the same command as the printed keyboard shortcut. */
export function bindButtons(container: HTMLElement, commands: ReadonlyMap<string, () => void>): void {
  for (const button of container.querySelectorAll<HTMLButtonElement>('button[data-key]')) {
    const run = commands.get(button.dataset.key!);
    if (!run) throw new Error('Unbound shortcut: ' + button.dataset.key);
    button.addEventListener('click', run);
    button.addEventListener('keydown', preventRepeatedActivation);
  }
}

function preventRepeatedActivation(event: KeyboardEvent): void {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
}
