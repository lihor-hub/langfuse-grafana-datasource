import { expect, test } from '@grafana/plugin-e2e';

const uiRoot = 'https://ui.example.test/langfuse';
const allLabels = {
  type: 'SPAN',
  environment: 'synthetic',
  providedModelName: 'demo-model',
  traceName: 'demo-trace',
  release: 'demo-release',
  promptName: 'demo-prompt',
};

for (const detailed of [false, true]) {
  test(`Explore renders selected labels and usable UI links, detailed groups=${detailed}`, async ({
    page,
    explorePage,
    readProvisionedDataSource,
  }) => {
    const datasource = await readProvisionedDataSource({ fileName: 'datasources.yml' });
    // No external host is contacted: only the synthetic UI destination is
    // intercepted. Observation reads still traverse the real Grafana proxy.
    await page.context().route(`${uiRoot}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<h1>Synthetic Langfuse destination</h1>',
      })
    );
    const groups = detailed ? ['basic', 'model', 'prompt', 'trace_context'] : ['basic'];
    const definition = { type: 'SPAN', fieldGroups: groups, ceiling: 1 };
    const panes = {
      observation: {
        datasource: datasource.uid,
        queries: [
          {
            refId: 'A',
            kind: 'observations',
            datasource: { uid: datasource.uid, type: 'lihorhub-langfuse-datasource' },
            observationsQuery: JSON.stringify(definition),
          },
        ],
        range: { from: '1785927600000', to: '1785931200000' },
      },
    };
    const responsePromise = page.waitForResponse(
      (response) => new URL(response.url()).pathname.endsWith('/api/public/v2/observations') && response.ok()
    );
    await page.goto(`/explore?schemaVersion=1&panes=${encodeURIComponent(JSON.stringify(panes))}&orgId=1`);
    const response = await responsePromise;
    const url = new URL(response.url());
    expect(url.pathname).toContain('/api/datasources/proxy/');
    expect(url.searchParams.get('fields')).toBe(`core,${groups.join(',')}`);
    const body = await response.json();
    expect(body.data[0]).toMatchObject({ id: 'observation-e2e', projectId: 'project-e2e', traceId: 'trace-e2e' });
    if (detailed) {
      // These high-cardinality values really arrived; their absence from the
      // rendered labels is not just an empty-fixture false positive.
      expect(body.data[0]).toMatchObject({ userId: 'synthetic-user', sessionId: 'synthetic-session' });
    }
    const editor = explorePage.getQueryEditorRow('A');
    await expect(editor.getByRole('button', { name: 'Logs', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('demo-span', { exact: true }).first()).toBeVisible();

    // Verified in Grafana 12.3.11 and 13.3.2: LogsMetaRow renders common labels
    // via LogLabels as key=value strings; after three it exposes Expand labels.
    const expand = page.getByRole('button', { name: 'Expand labels', exact: true });
    if (detailed) {
      await expand.click();
    }
    for (const [key, value] of Object.entries(allLabels)) {
      const label = page.getByText(`${key}=${value}`, { exact: true });
      if (detailed || key === 'type' || key === 'environment') {
        await expect(label.first()).toBeVisible();
      } else {
        await expect(label).toHaveCount(0);
      }
    }
    for (const key of ['id', 'projectId', 'traceId', 'userId', 'sessionId']) {
      await expect(page.getByText(new RegExp(`^${key}=`))).toHaveCount(0);
    }

    // Both legacy LogRow and modern LogLine open details on body click.
    // Their details use DataLinkButton with the configured link title/href.
    await page.getByText('demo-span', { exact: true }).first().click();
    const traceUrl = `${uiRoot}/project/project-e2e/traces/trace-e2e`;
    for (const [kind, expected] of [
      ['trace', traceUrl],
      ['observation', `${traceUrl}?observation=observation-e2e`],
    ]) {
      const link = page.getByRole('link', { name: `View ${kind} in Langfuse`, exact: true }).first();
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute('href', expected);
      await expect(link).toHaveAttribute('target', '_blank');
      expect(await link.getAttribute('href')).not.toContain('/api/datasources/proxy/');
      const opened = page.waitForEvent('popup');
      await link.click();
      const destination = await opened;
      await destination.waitForURL(expected);
      await expect(destination.getByRole('heading', { name: 'Synthetic Langfuse destination' })).toBeVisible();
      await destination.close();
    }

    // The rich context and filters survive an actual table/log round trip.
    await editor.getByRole('button', { name: 'Table', exact: true }).click();
    await editor.getByRole('button', { name: 'Logs', exact: true }).click();
    await editor.getByRole('button', { name: 'Advanced JSON', exact: true }).click();
    expect(JSON.parse(await editor.getByRole('textbox', { name: 'Observation query (JSON)' }).inputValue())).toEqual({
      ...definition,
      format: 'logs',
    });
  });
}
