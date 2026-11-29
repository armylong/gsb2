export function scrollToPara(docId: string, paraId: string) {
  // 等 React 渲染完再滚动
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const el = document.getElementById(`para-${docId}-${paraId}`);
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('flash');
      window.setTimeout(() => el.classList.remove('flash'), 1800);
    }),
  );
}
