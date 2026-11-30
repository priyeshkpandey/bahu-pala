import Toast from 'bootstrap/js/dist/toast';
import { el } from './dom.ts';

export function toast(message: string): void {
  const host = document.getElementById('toasts');
  if (!host) return;
  const node = el(
    'div',
    {
      class: 'toast align-items-center',
      attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
    },
    el('div', { class: 'd-flex' }, el('div', { class: 'toast-body', text: message })),
  );
  host.append(node);
  node.addEventListener('hidden.bs.toast', () => node.remove());
  new Toast(node, { delay: 2500 }).show();
}

export async function copyText(text: string, okMessage: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMessage);
  } catch {
    toast('Copy failed: select the text and copy manually.');
  }
}
