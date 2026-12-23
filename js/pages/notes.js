document.addEventListener('DOMContentLoaded', () => {
  // 若兜底计时器已让正文可见，就不再隐藏它重新播放入场动画。
  if (!document.documentElement.classList.contains('notes-pending')) return;
  document.documentElement.classList.remove('notes-pending');
  window.initPageReveal?.(document.querySelector('.notes-main'), '.notes-intro > *, .notes-list > .note-article');
});
