import { BarChart, LineChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import type { EChartsCoreOption } from 'echarts/core';
import { init, use } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { el } from '../dom.ts';

use([LineChart, BarChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

const css = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** ECharts theme read from Tabler's CSS variables so charts follow light/dark. */
export function theme() {
  return {
    palette: [
      css('--blue', '#4299e1'),
      css('--green', '#2fb344'),
      css('--orange', '#f76707'),
      css('--purple', '#ae3ec9'),
      css('--red', '#d63939'),
      css('--azure', '#4299e1'),
    ],
    text: css('--secondary', '#667382'),
    grid: css('--border-color', '#e6e7e9'),
  };
}

const live = new Set<{ dispose(): void }>();
export function disposeCharts(): void {
  for (const c of live) c.dispose();
  live.clear();
}

export interface Series {
  name: string;
  data: number[];
  type?: 'line' | 'bar';
  stack?: string;
}

/** Cartesian chart (categories on x). `horizontal` flips to a bar chart with categories on y. */
export function chart(
  categories: string[],
  series: Series[],
  opts: { height?: number; horizontal?: boolean } = {},
): HTMLElement {
  const host = el('div');
  host.style.height = `${opts.height ?? 260}px`;
  queueMicrotask(() => {
    if (!host.isConnected) return;
    const t = theme();
    const c = init(host);
    live.add(c);
    const axisCat = {
      type: 'category',
      data: categories,
      axisLabel: { color: t.text },
      axisLine: { lineStyle: { color: t.grid } },
    };
    const axisVal = {
      type: 'value',
      axisLabel: { color: t.text },
      splitLine: { lineStyle: { color: t.grid } },
    };
    const option: EChartsCoreOption = {
      color: t.palette,
      textStyle: { color: t.text },
      tooltip: { trigger: 'axis' },
      legend: series.length > 1 ? { textStyle: { color: t.text }, top: 0 } : undefined,
      grid: { left: 8, right: 16, top: series.length > 1 ? 32 : 12, bottom: 8, containLabel: true },
      xAxis: opts.horizontal ? axisVal : axisCat,
      yAxis: opts.horizontal ? { ...axisCat, inverse: true } : axisVal,
      series: series.map((s) => ({
        name: s.name,
        type: opts.horizontal ? 'bar' : (s.type ?? 'line'),
        data: s.data,
        stack: s.stack,
        smooth: false,
        showSymbol: categories.length < 40,
      })),
    };
    c.setOption(option);
    new ResizeObserver(() => c.resize()).observe(host);
  });
  return host;
}
