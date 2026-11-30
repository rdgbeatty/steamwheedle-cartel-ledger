export function closeOnBackdropClick(dialog) {
  let pressedBackdrop = false;

  function isOnBackdrop({ target, clientX, clientY }) {
    if (target !== dialog) return false;
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return clientX < left || clientX > right || clientY < top || clientY > bottom;
  }

  dialog.addEventListener('pointerdown', (event) => { pressedBackdrop = isOnBackdrop(event); });
  dialog.addEventListener('click', (event) => {
    if (pressedBackdrop && isOnBackdrop(event)) dialog.close();
    pressedBackdrop = false;
  });
}
