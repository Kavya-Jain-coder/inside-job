import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildEdition } from '../../src/report/edition.ts';
import type { Edition } from '../../src/report/edition.ts';
import { nightFacts } from '../../src/report/facts.ts';
import { fillBigNight } from './big-night.ts';
import { openMadeUpNight } from './nights.ts';

export const SAMPLE_PAGE = new URL('../../docs/sample/morning.html', import.meta.url);

/** An edition made from a made-up night. It says so at the top. */
export async function sampleEdition(): Promise<Edition> {
  const directory = mkdtempSync(join(tmpdir(), 'inside-job-sample-'));
  const night = openMadeUpNight(directory);
  try {
    fillBigNight(night);
    return await buildEdition(nightFacts(night.ledger), undefined, { sample: true, timeZone: 'UTC' });
  } finally {
    night.ledger.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

// `node test/report/write-sample.ts` renews the page in docs/sample.
if (import.meta.filename === process.argv[1]) writeFileSync(SAMPLE_PAGE, (await sampleEdition()).html);
