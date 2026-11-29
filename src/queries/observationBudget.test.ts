import { dateTime, type DataQueryRequest } from '@grafana/data';
import { LangfuseClientError } from '../client/errors';
import type { LangfuseObservabilityClient } from '../client/types';
import type { LangfuseQuery } from '../types';
import { runObservationQuery } from './observations';

const request = {
  range: { from: dateTime('2026-11-01T00:00:00Z'), to: dateTime('2026-11-02T00:00:00Z') },
} as DataQueryRequest<LangfuseQuery>;
const row = {
  id: 'o1',
  projectId: 'p1',
  traceId: 't1',
  type: 'SPAN',
  name: 'synthetic',
  startTime: '2026-11-01T01:00:00Z',
};
const warning =
  'Observation results may be incomplete: stopped after 50 page requests. Narrow the time range or filters.';
const listObservations = jest.fn();
const client = { listObservations } as unknown as LangfuseObservabilityClient;
const run = (definition = {}, signal = new AbortController().signal) =>
  runObservationQuery(client, { refId: 'A', observationsQuery: JSON.stringify(definition) }, request, signal);
const page = (index: number, data: object[] = []) => ({ data, meta: { cursor: `opaque-sensitive-${index} /+?=` } });
beforeEach(() => listObservations.mockReset());

it.each(['table', 'logs'])(
  'counts all 50 pages and preserves %s schemas for empty and mixed incomplete results',
  async (format) => {
    for (const populated of [false, true]) {
      listObservations.mockReset().mockImplementation(async () => {
        const index = listObservations.mock.calls.length;
        return page(index, populated && index % 2 === 0 ? [{ ...row, id: `o${index}` }] : []);
      });
      const [frame] = await run({ format, ceiling: 5000 });
      expect(listObservations).toHaveBeenCalledTimes(50);
      expect(frame.length).toBe(populated ? 25 : 0);
      expect(frame.meta?.preferredVisualisationType).toBe(format);
      expect(frame.fields.length).toBeGreaterThan(0);
      expect(frame.meta?.notices).toEqual([{ severity: 'warning', text: warning }]);
      expect(JSON.stringify(frame.meta)).not.toContain('opaque-sensitive');
    }
  }
);

it.each([1, 1000, 5000])('has a fixed request budget independent of row ceiling %s', async (ceiling) => {
  listObservations.mockImplementation(async () => page(listObservations.mock.calls.length));
  const [frame] = await run({ ceiling });
  expect(listObservations).toHaveBeenCalledTimes(50);
  expect(listObservations.mock.calls.every(([sent]) => sent.limit === Math.min(1000, ceiling))).toBe(true);
  expect(frame.meta?.notices?.[0].text).toBe(warning);
});

it.each([false, true])('finishes normally when request 50 is final, populated=%s', async (populated) => {
  listObservations.mockImplementation(async () => {
    const index = listObservations.mock.calls.length;
    return index === 50 ? { data: populated ? [row] : [], meta: {} } : page(index);
  });
  const [frame] = await run();
  expect(listObservations).toHaveBeenCalledTimes(50);
  expect(frame.length).toBe(populated ? 1 : 0);
  expect(frame.meta?.notices).toBeUndefined();
});

it.each([false, true])('retains row-ceiling semantics on the last permitted page, cursor=%s', async (more) => {
  listObservations.mockImplementation(async () => {
    const index = listObservations.mock.calls.length;
    return index === 50 ? { data: [row], meta: more ? { cursor: 'next' } : {} } : page(index);
  });
  const [frame] = await run({ ceiling: 1 });
  expect(listObservations).toHaveBeenCalledTimes(50);
  if (more) {
    expect(frame.meta?.notices?.[0].text).toMatch(/truncated at the 1 row ceiling/);
    expect(frame.meta?.notices?.[0].text).not.toContain('50 page');
  } else {
    expect(frame.meta?.notices).toBeUndefined();
  }
});

it.each(['repeated', 'envelope', 'row', 'oversized', 'http', 'cancelled'])(
  'does not turn a last-page %s error into a successful partial result',
  async (scenario) => {
    const controller = new AbortController();
    listObservations.mockImplementation(async () => {
      const index = listObservations.mock.calls.length;
      if (index < 50) {
        return page(index, index === 1 ? [row] : []);
      }
      switch (scenario) {
        case 'repeated':
          return page(49);
        case 'envelope':
          return { data: [], meta: { cursor: 3 } };
        case 'row':
          return page(index, [{ ...row, startTime: 'synthetic-sensitive-payload' }]);
        case 'oversized':
          return page(
            index,
            Array.from({ length: 1000 }, () => row)
          );
        case 'http':
          throw new LangfuseClientError('server', 'synthetic-sensitive-payload');
        default:
          controller.abort('synthetic-sensitive-payload');
          return page(index);
      }
    });
    await expect(run({ ceiling: 1000 }, controller.signal)).rejects.toMatchObject({
      kind: scenario === 'http' ? 'server' : scenario === 'cancelled' ? 'cancelled' : 'malformed-response',
    });
    expect(listObservations).toHaveBeenCalledTimes(50);
  }
);

it('rejects repeated cursors even on empty pages', async () => {
  listObservations.mockResolvedValue(page(1));
  await expect(run()).rejects.toMatchObject({ kind: 'malformed-response' });
  expect(listObservations).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  'stops on cancellation after an empty continuation response, populated first=%s',
  async (populated) => {
    const controller = new AbortController();
    listObservations.mockImplementation(async () => {
      const index = listObservations.mock.calls.length;
      if (index === 2) {
        controller.abort('synthetic-sensitive-reason');
      }
      return page(index, populated && index === 1 ? [row] : []);
    });
    await expect(run({}, controller.signal)).rejects.toMatchObject({ kind: 'cancelled' });
    expect(listObservations).toHaveBeenCalledTimes(2);
  }
);
