import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { TursoAdapter } from '../../../src/server/db/tursoAdapter';

describe('TursoAdapter counters', () => {
  let directory: string;
  let db: TursoAdapter;
  const inOneHour = () => new Date(Date.now() + 60 * 60 * 1000);

  beforeEach(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'slowpost-db-'));
    db = new TursoAdapter({ url: `file:${path.join(directory, 'test.sqlite')}`, authToken: 'unused' });
    await db.ensureSchema();
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('counts each key separately', async () => {
    expect(await db.incrementCounter('a', inOneHour())).toBe(1);
    expect(await db.incrementCounter('a', inOneHour())).toBe(2);
    expect(await db.incrementCounter('b', inOneHour())).toBe(1);
  });

  it('gives every simultaneous caller a different count', async () => {
    const counts = await Promise.all(Array.from({ length: 20 }, () => db.incrementCounter('a', inOneHour())));
    expect(counts.sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
  });

  it('keeps the original expiry, and starts again once it passes', async () => {
    await db.incrementCounter('a', inOneHour());
    await db.incrementCounter('a', new Date(Date.now() - 1000));
    expect(await db.incrementCounter('a', inOneHour())).toBe(3);

    await db.incrementCounter('b', new Date(Date.now() - 1000));
    expect(await db.incrementCounter('b', inOneHour())).toBe(1);
  });

  it('resets a counter', async () => {
    await db.incrementCounter('a', inOneHour());
    await db.resetCounter('a');
    expect(await db.incrementCounter('a', inOneHour())).toBe(1);
  });
});
