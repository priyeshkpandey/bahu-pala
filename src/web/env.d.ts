declare module 'bootstrap/js/dist/collapse';
declare module 'bootstrap/js/dist/tab';
declare module 'bootstrap/js/dist/toast' {
  export default class Toast {
    constructor(el: Element, opts?: { delay?: number });
    show(): void;
  }
}
declare module '*.scss';
declare module '*.svg?raw' {
  const s: string;
  export default s;
}
interface ImportMetaEnv {
  readonly VITE_APP_VERSION?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
