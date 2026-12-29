// Mejoras opcionales: sin esto, el panel funciona igual.
const links = [...document.querySelectorAll('.side nav a')];
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.querySelector('.top details')?.removeAttribute('open');
  if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  links[Number(e.key) - 1]?.click();
});
// Vista previa del DM mientras se escribe.
for (const out of document.querySelectorAll('[data-from]')) {
  const field = document.getElementById(out.dataset.from);
  const empty = out.dataset.empty;
  const show = () => {
    const value = out.dataset.from === 'keywords' ? field.value.split(',')[0] : field.value;
    out.textContent = value.trim() || empty;
  };
  field.addEventListener('input', show);
  show();
}
