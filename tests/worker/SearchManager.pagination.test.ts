import { describe, it, expect, beforeEach, afterEach, mock } from 'bun:test';

mock.module('../../src/services/domain/ModeManager.js', () => ({
  ModeManager: {
    getInstance: () => ({
      getActiveMode: () => ({
        name: 'code',
        prompts: {},
        observation_types: [
          { id: 'discovery', icon: 'I' },
        ],
        observation_concepts: [],
      }),
      getObservationTypes: () => [{ id: 'discovery', icon: 'I' }],
      getTypeIcon: (_type: string) => 'I',
      getWorkEmoji: () => 'W',
    }),
  },
}));

import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';

const PROJECT = 'pagination-test';
const MEMORY_SESSION_ID = 'mem-session-pagination';
const CONTENT_SESSION_ID = 'content-pagination';

interface SeededObservation {
  id: number;
  epoch: number;
}

function seedObservations(store: SessionStore, count: number): SeededObservation[] {
  const sdkId = store.createSDKSession(CONTENT_SESSION_ID, PROJECT, 'initial prompt');
  store.updateMemorySessionId(sdkId, MEMORY_SESSION_ID);

  const stepMs = 60_000;
  const baseEpoch = Date.now() - count * stepMs;

  const seeded: SeededObservation[] = [];
  for (let i = 0; i < count; i++) {
    const epoch = baseEpoch + i * stepMs;
    const result = store.storeObservation(
      MEMORY_SESSION_ID,
      PROJECT,
      {
        type: 'discovery',
        title: `Synthetic observation #${i + 1}`,
        subtitle: null,
        facts: [],
        narrative: `Narrative for synthetic observation ${i + 1}`,
        concepts: [],
        files_read: [],
        files_modified: [],
      },
      i + 1,
      0,
      epoch
    );
    seeded.push({ id: result.id, epoch: result.createdAtEpoch });
  }
  return seeded;
}

function extractObservationIds(formattedText: string): number[] {
  const ids: number[] = [];
  const rowRegex = /^\|\s*#(\d+)\s*\|/gm;
  let match: RegExpExecArray | null;
  while ((match = rowRegex.exec(formattedText)) !== null) {
    ids.push(Number(match[1]));
  }
  return ids;
}

function makeStubChromaSync(seeded: SeededObservation[]): any {
  return {
    queryChroma: async (
      _query: string,
      _limit: number,
      _whereFilter?: Record<string, any>
    ) => ({
      ids: seeded.map(o => o.id),
      distances: seeded.map(() => 0.5),
      metadatas: seeded.map(o => ({
        doc_type: 'observation',
        project: PROJECT,
        created_at_epoch: o.epoch,
      })),
    }),
  };
}

describe('SearchManager.search() offset pagination (Chroma branch)', () => {
  let db: Database;
  let store: SessionStore;
  let search: SessionSearch;

  beforeEach(() => {
    db = new Database(':memory:');
    db.run('PRAGMA foreign_keys = ON');
    store = new SessionStore(db);
    search = new SessionSearch(db);
  });

  afterEach(() => {
    db.close();
  });

  it('(a) offset=0 and offset=5 produce disjoint, contiguous pages', async () => {
    const seeded = seedObservations(store, 20);
    const stubChroma = makeStubChromaSync(seeded);
    const manager = new SearchManager(
      search,
      store,
      stubChroma as any,
      new FormattingService(),
      new TimelineService()
    );

    const page1 = await manager.search({
      query: 'synthetic',
      project: PROJECT,
      type: 'observations',
      orderBy: 'date_asc',
      limit: 5,
      offset: 0,
    });
    const page2 = await manager.search({
      query: 'synthetic',
      project: PROJECT,
      type: 'observations',
      orderBy: 'date_asc',
      limit: 5,
      offset: 5,
    });

    const ids1 = extractObservationIds(page1.content[0].text);
    const ids2 = extractObservationIds(page2.content[0].text);

    expect(ids1).toEqual(seeded.slice(0, 5).map(o => o.id));
    expect(ids2).toEqual(seeded.slice(5, 10).map(o => o.id));
    expect(ids1.some(id => ids2.includes(id))).toBe(false);
  });

  it('(b) offset past total returns empty page (not isError)', async () => {
    const seeded = seedObservations(store, 20);
    const stubChroma = makeStubChromaSync(seeded);
    const manager = new SearchManager(
      search,
      store,
      stubChroma as any,
      new FormattingService(),
      new TimelineService()
    );

    const response = await manager.search({
      query: 'synthetic',
      project: PROJECT,
      type: 'observations',
      orderBy: 'date_asc',
      limit: 5,
      offset: 20,
    });

    expect(response.isError).not.toBe(true);
    const ids = extractObservationIds(response.content[0].text);
    expect(ids).toEqual([]);
  });
});
