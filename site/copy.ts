for (const card of document.querySelectorAll('.prompt')) {
  const button = card.querySelector('button')!;
  const field = card.querySelector('textarea')!;
  const status = card.querySelector('[role=status]')!;
  button.addEventListener('click', () => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(field.value);
        status.textContent = 'Copied';
      } catch {
        card.querySelector('details')!.open = true;
        field.focus();
        field.select();
        status.textContent = 'Select Copy from the text menu or press Ctrl/Cmd+C.';
      }
    })();
  });
}
