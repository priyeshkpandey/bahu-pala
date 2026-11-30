import 'bootstrap/js/dist/collapse';
import 'bootstrap/js/dist/tab';
import './styles/app.scss';
import type { AnalyzeResult } from './api.ts';
import { ApiFailure, analyze, getReport } from './api.ts';
import { ERROR_COPY } from './copy.ts';
import { icon } from './dom.ts';
import sprite from './icons/sprite.svg?raw';
import { initTelemetry, pageStart } from './telemetry/init.ts';
import { startWorkflow, track } from './telemetry/track.ts';
import { renderHome, renderLoading } from './views/home.ts';
import { renderPrivacy } from './views/privacy.ts';
import { renderReport } from './views/report.ts';

const root = document.getElementById('app') as HTMLElement;
document.body.insertAdjacentHTML('afterbegin', sprite); // static, build-time asset (not user input)

function setupTheme(): void {
  const btn = document.getElementById('theme-toggle');
  if (!btn) return;
  const paint = () => {
    const dark = document.documentElement.getAttribute('data-bs-theme') === 'dark';
    btn.replaceChildren(icon(dark ? 'sun' : 'moon'));
    btn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  };
  btn.addEventListener('click', () => {
    const next =
      document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-bs-theme', next);
    try {
      localStorage.setItem('theme', next);
    } catch {}
    track('theme_toggle', { theme: next });
    paint();
  });
  paint();
}

const errorView = (code: string) =>
  ERROR_COPY[code] ?? ERROR_COPY.UPSTREAM_ERROR ?? { title: 'Error', body: 'Please try again.' };

function showHome(error?: { title: string; body: string }): void {
  pageStart('home');
  document.title = 'PR Risk Gate · deterministic risk reports for GitHub pull requests';
  renderHome(root, { onSubmit: (url, source) => void run(url, source) }, error);
}

function showResult(result: AnalyzeResult, push: boolean): void {
  pageStart('report');
  document.title = `${result.report.band} risk (${result.report.score}) · ${result.pr.owner}/${result.pr.repo}#${result.pr.number}`;
  if (push) history.pushState({}, '', `/r/${result.id}`);
  renderReport(root, result, () => {
    history.pushState({}, '', '/');
    showHome();
  });
  window.scrollTo({ top: 0 });
}

async function run(url: string, source: 'input' | 'example'): Promise<void> {
  const t0 = performance.now();
  startWorkflow();
  track('analyze_submit', { source });
  renderLoading(root, url);
  try {
    const result = await analyze(url);
    track('analyze_result', {
      ok: true,
      ms: Math.round(performance.now() - t0),
      cached: result.cached,
    });
    showResult(result, true);
  } catch (e) {
    const code = e instanceof ApiFailure ? e.code : 'NETWORK';
    track('analyze_result', { ok: false, code });
    showHome(errorView(code));
  }
}

async function route(): Promise<void> {
  if (location.pathname === '/privacy') {
    pageStart('privacy');
    document.title = 'Privacy · PR Risk Gate';
    return renderPrivacy(root);
  }
  const m = /^\/r\/([A-Za-z0-9_-]{6,32})\/?$/.exec(location.pathname);
  if (!m?.[1]) return showHome();
  renderLoading(root, 'Loading saved report…');
  try {
    showResult(await getReport(m[1]), false);
  } catch (e) {
    showHome(errorView(e instanceof ApiFailure ? e.code : 'NETWORK'));
  }
}

initTelemetry();
setupTheme();
window.addEventListener('popstate', () => void route());
document.addEventListener('click', (e) => {
  const a = (e.target as Element | null)?.closest?.('a[href="/privacy"]');
  if (a) {
    e.preventDefault();
    history.pushState({}, '', '/privacy');
    void route();
  }
});
document.getElementById('brand')?.addEventListener('click', (e) => {
  e.preventDefault();
  history.pushState({}, '', '/');
  showHome();
});
void route();
