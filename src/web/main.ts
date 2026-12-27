import 'bootstrap/js/dist/collapse';
import 'bootstrap/js/dist/tab';
import './styles/app.scss';
import { parseGithubUrl } from '../core/parse-url.ts';
import type { AnalyzeResult, ScanResult } from './api.ts';
import { ApiFailure, analyze, getReport, getSnapshot, nextScanPage, startScan } from './api.ts';
import { mountStats } from './components/stats.ts';
import { ERROR_COPY } from './copy.ts';
import { icon } from './dom.ts';
import sprite from './icons/sprite.svg?raw';
import { initTelemetry, pageStart } from './telemetry/init.ts';
import { startWorkflow, track } from './telemetry/track.ts';
import { renderHome, renderLoading } from './views/home.ts';
import { renderMethodology } from './views/methodology.ts';
import { renderPrivacy } from './views/privacy.ts';
import { renderRepo } from './views/repo.ts';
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
  // Stats load only after the input is interactive and idle; failure or the 10% holdout simply omits them.
  const slot = document.getElementById('stats-slot');
  const ins = document.getElementById('insights');
  const load = () => slot && ins && void mountStats(slot, ins);
  if ('requestIdleCallback' in window) requestIdleCallback(load, { timeout: 3000 });
  else setTimeout(load, 500);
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

function showRepo(scan: ScanResult, snapshot: boolean): void {
  pageStart(snapshot ? 'snapshot' : 'repo');
  document.title = `Review queue · ${scan.owner}/${scan.repo}`;
  renderRepo(
    root,
    scan,
    {
      loadMore: snapshot ? undefined : nextScanPage,
      analyze,
      onBack: () => {
        history.pushState({}, '', '/');
        showHome();
      },
    },
    snapshot,
  );
  window.scrollTo({ top: 0 });
}

async function runRepo(url: string, source: 'input' | 'example'): Promise<void> {
  const t0 = performance.now();
  track('repo_scan_submit', { source });
  renderLoading(root, url, 'Scanning open pull requests…');
  try {
    const scan = await startScan(url);
    track('repo_scan_result', {
      ok: true,
      ms: Math.round(performance.now() - t0),
      truncated: scan.truncated,
      cached: scan.cache_hit,
    });
    history.pushState({}, '', `/s/${scan.id}`);
    showRepo(scan, false);
  } catch (e) {
    const code = e instanceof ApiFailure ? e.code : 'NETWORK';
    track('repo_scan_result', { ok: false, code });
    showHome(errorView(code));
  }
}

async function run(url: string, source: 'input' | 'example'): Promise<void> {
  const parsed = parseGithubUrl(url);
  if (!parsed.ok) return showHome(errorView(parsed.code));
  if (parsed.kind === 'repo') return runRepo(url, source);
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
  if (location.pathname === '/methodology') {
    pageStart('methodology');
    document.title = 'How the statistics are calculated · PR Risk Gate';
    return renderMethodology(root);
  }
  if (location.pathname === '/privacy') {
    pageStart('privacy');
    document.title = 'Privacy · PR Risk Gate';
    return renderPrivacy(root);
  }
  const s = /^\/s\/([A-Za-z0-9_-]{6,32})\/?$/.exec(location.pathname);
  if (s?.[1]) {
    renderLoading(root, 'Loading shared snapshot…');
    try {
      return showRepo(await getSnapshot(s[1]), true);
    } catch (e) {
      return showHome(errorView(e instanceof ApiFailure ? e.code : 'NETWORK'));
    }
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
  const a = (e.target as Element | null)?.closest?.('a[href="/privacy"], a[href="/methodology"]');
  if (a) {
    e.preventDefault();
    history.pushState({}, '', a.getAttribute('href') ?? '/');
    void route();
  }
});
// Funnel instrumentation: data-cta elements and external links (host only; paths could name repos).
document.addEventListener('click', (e) => {
  try {
    const t = e.target as Element | null;
    const view = location.pathname.split('/')[1] || 'home';
    const cta = t?.closest?.('[data-cta]')?.getAttribute('data-cta');
    if (cta) track('cta_click', { id: cta.slice(0, 30), view: view.slice(0, 20) });
    const a = t?.closest?.('a[href^="http"]') as HTMLAnchorElement | null;
    if (a && a.host !== location.host)
      track('outbound_click', { host: a.host.slice(0, 60), view: view.slice(0, 20) });
  } catch {
    // metrics must never break the UI
  }
});
document.getElementById('brand')?.addEventListener('click', (e) => {
  e.preventDefault();
  history.pushState({}, '', '/');
  showHome();
});
void route();
