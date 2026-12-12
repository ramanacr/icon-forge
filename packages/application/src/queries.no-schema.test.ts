import { describe, expect, it } from 'vitest';
import type { ProjectV1 } from '@iconforge/project-model';
import { runQuery } from './queries.js';

// Vitest runs each file in its own module graph, so the schema entry is not loaded here.
describe('command.schemas without the schema entry', () => {
  it('reports the schema as unavailable until @iconforge/application/command-schemas is loaded', async () => {
    expect(() => runQuery(null as unknown as ProjectV1, { type: 'command.schemas' })).toThrow('query.command-schemas.unavailable');
    await import('./command-schemas.js');
    expect(runQuery(null as unknown as ProjectV1, { type: 'command.schemas' }).types).toContain('icon.add');
  });
});
