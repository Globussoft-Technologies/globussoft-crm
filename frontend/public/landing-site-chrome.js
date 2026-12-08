(() => {
  const header = document.querySelector('.legal-marketing-header');
  const nav = header?.querySelector('.marketing-nav');
  const menuButton = header?.querySelector('.hamburger');

  if (!header) return;

  const updateScrollState = () => {
    header.classList.toggle('scrolled', window.scrollY > 8);
  };

  const toggleMenu = () => {
    const open = nav?.classList.toggle('is-open') || false;
    menuButton?.setAttribute('aria-expanded', String(open));
  };

  window.addEventListener('scroll', updateScrollState, { passive: true });
  menuButton?.addEventListener('click', toggleMenu);
  nav?.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      nav.classList.remove('is-open');
      menuButton?.setAttribute('aria-expanded', 'false');
    });
  });
  updateScrollState();
})();
