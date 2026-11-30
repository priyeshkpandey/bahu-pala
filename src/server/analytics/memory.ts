import type { Analytics, Row } from './analytics.ts';

export class MemoryAnalytics implements Analytics {
  private fixtures = new Map<string, Row[]>();

  set(name: string, rows: Row[]) {
    this.fixtures.set(name, rows);
  }
  async query(name: string): Promise<Row[]> {
    return this.fixtures.get(name) ?? [];
  }
}
