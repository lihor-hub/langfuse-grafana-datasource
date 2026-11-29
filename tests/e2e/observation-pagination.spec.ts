import { expect, test } from '@grafana/plugin-e2e';

const warning =
  'Observation results may be incomplete: stopped after 50 page requests. Narrow the time range or filters.';
const cases = [
  { scenario: 'empty-continuation', pages: 3, populated: true, incomplete: false, format: 'table' },
  { scenario: 'budget-empty', pages: 50, populated: false, incomplete: true, format: 'table' },
  { scenario: 'budget-mixed', pages: 50, populated: true, incomplete: true, format: 'logs' },
  { scenario: 'budget-final', pages: 50, populated: false, incomplete: false, format: 'table' },
];

for (const { scenario, pages, populated, incomplete, format } of cases) {
  test(`observation ${scenario} through the Grafana proxy`, async ({
    page,
    readProvisionedDataSource,
    gotoDashboardPage,
  }) => {
    const datasource = await readProvisionedDataSource({ fileName: 'datasources.yml' });
    const uid = `observation-${scenario}`;
    const created = await page.request.post('/api/dashboards/db', {
      data: {
        overwrite: true,
        dashboard: {
          uid,
          title: uid,
          schemaVersion: 39,
          time: { from: '2026-08-05T11:00:00Z', to: '2026-08-05T12:00:00Z' },
          panels: [
            {
              id: 1,
              title: 'Observation pagination',
              type: format,
              gridPos: { h: 12, w: 24, x: 0, y: 0 },
              datasource: { uid: datasource.uid, type: 'lihorhub-langfuse-datasource' },
              targets: [
                {
                  refId: 'A',
                  kind: 'observations',
                  observationsQuery: JSON.stringify({ name: `fixture-${scenario}`, format, fieldGroups: ['basic'] }),
                },
              ],
            },
          ],
        },
      },
    });
    await expect(created).toBeOK();
    try {
      const sent: URL[] = [];
      const cursors: Array<string | undefined> = [];
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (url.pathname.endsWith('/api/public/v2/observations')) {
          sent.push(url);
        }
      });
      page.on('response', async (response) => {
        if (new URL(response.url()).pathname.endsWith('/api/public/v2/observations') && response.ok()) {
          const body = await response.json();
          cursors.push(body.meta.cursor);
        }
      });
      const dashboard = await gotoDashboardPage({ uid });
      const panel = dashboard.getPanelByTitle('Observation pagination');
      await expect.poll(() => cursors.length).toBe(pages);
      await expect(panel.getErrorIcon()).not.toBeVisible();
      expect(sent).toHaveLength(pages);
      for (const [index, url] of sent.entries()) {
        expect(url.pathname).toContain('/api/datasources/proxy/');
        expect(url.searchParams.get('cursor')).toBe(index === 0 ? null : cursors[index - 1]);
        expect(url.searchParams.get('fields')).toBe('core,basic');
        expect(Number(url.searchParams.get('limit'))).toBeLessThanOrEqual(1000);
        expect(url.searchParams.get('filter')).toBe(sent[0].searchParams.get('filter'));
      }
      if (populated) {
        await expect(panel.locator).toContainText('demo-span');
      } else {
        await expect(panel.locator).not.toContainText('demo-span');
      }
      if (incomplete) {
        const notice = page.getByText(warning, { exact: true });
        const icon = panel.locator.getByTestId('icon-exclamation-triangle').first();
        // Grafana 12.3's Icon has no data-testid. Its notice is a tooltip on an
        // otherwise unlabelled header SVG: hover header icons until the exact
        // warning is exposed. Never infer success from an icon alone.
        if (await icon.count()) {
          await expect(icon).toBeVisible();
          await icon.hover();
          // Newer PanelChrome may use a status popover instead of a tooltip.
          try {
            await expect(notice).toBeVisible({ timeout: 1500 });
          } catch {
            await icon.click();
          }
        } else {
          await expect.poll(() => panel.locator.locator('svg:visible').count()).toBeGreaterThan(0);
          for (const headerIcon of await panel.locator.locator('svg:visible').all()) {
            await headerIcon.hover();
            try {
              await expect(notice).toBeVisible({ timeout: 1000 });
              break;
            } catch {
              // Try the next header icon, but the final exact-text assertion is mandatory.
            }
          }
        }
        await expect(notice).toBeVisible();
      } else {
        await expect(page.getByText(warning, { exact: true })).not.toBeVisible();
      }
    } finally {
      await page.request.delete(`/api/dashboards/uid/${uid}`);
    }
  });
}
