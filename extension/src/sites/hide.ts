/** hideCaptions for sites whose captions are page elements: a style that hides them while ours show. */
export function cssHider(selectors: string): (hide: boolean) => void {
  const style = document.createElement('style');
  style.textContent = `${selectors} { display: none !important; }`;
  return (hide) => {
    if (hide) (document.head ?? document.documentElement).appendChild(style);
    else style.remove();
  };
}
