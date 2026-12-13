import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addCoveredTopic,
  checkTopicRepeat,
  loadTopicHistory,
  topicSimilarity,
  tokenizeTopic,
  type TopicHistory,
} from '../src/research/topicHistory.js';

const history: TopicHistory = {
  channel: 'Veriova',
  topics: [
    {
      title: 'Roopkund skeleton lake',
      keywords: ['roopkund', 'skeleton lake'],
    },
    {
      title: 'Flannan Isles lighthouse keepers vanishing',
      keywords: ['flannan isles', 'lighthouse keepers', 'eilean mor'],
    },
    { title: 'Dyatlov Pass incident', keywords: ['dyatlov'] },
  ],
};

describe('topicHistory', () => {
  const tmpFiles: string[] = [];
  afterEach(async () => {
    for (const f of tmpFiles) await fs.remove(f);
    tmpFiles.length = 0;
  });

  it('tokenizes topics without stopwords and with simple plural folding', () => {
    expect(tokenizeTopic('The Mystery of the Lighthouse Keepers!')).toEqual([
      'mystery',
      'lighthouse',
      'keeper',
    ]);
  });

  it('scores a reworded topic as highly similar to the covered one', () => {
    expect(topicSimilarity('the lake of skeletons in roopkund', history.topics[0])).toBeGreaterThanOrEqual(0.6);
    expect(topicSimilarity('Bermuda Triangle disappearances', history.topics[0])).toBeLessThan(0.2);
  });

  it('flags a near-duplicate and gives a repeat penalty below 1', () => {
    const result = checkTopicRepeat('What happened to the Flannan Isles lighthouse keepers', history);
    expect(result.isRepeat).toBe(true);
    expect(result.matches[0].title).toBe('Flannan Isles lighthouse keepers vanishing');
    expect(result.penalty).toBeLessThan(1);
  });

  it('leaves a fresh topic unpenalised', () => {
    const result = checkTopicRepeat('Voynich manuscript', history);
    expect(result.isRepeat).toBe(false);
    expect(result.matches).toEqual([]);
    expect(result.penalty).toBe(1);
  });

  it('matches a single distinctive keyword such as "dyatlov"', () => {
    const result = checkTopicRepeat('new evidence from the dyatlov case', history);
    expect(result.isRepeat).toBe(true);
  });

  it('loads the seeded Veriova history from config/topic_history.json', () => {
    const loaded = loadTopicHistory();
    const titles = loaded.topics.map((t) => t.title.toLowerCase()).join(' | ');
    expect(titles).toContain('roopkund');
    expect(titles).toContain('flannan');
    expect(titles).toContain('dyatlov');
    expect(titles).toContain('doomsday');
    expect(titles).toContain('famine');
  });

  it('returns an empty history when the file is missing', () => {
    const loaded = loadTopicHistory(path.join(os.tmpdir(), `missing_${Date.now()}.json`));
    expect(loaded.topics).toEqual([]);
  });

  it('adds a covered topic once and refuses an exact duplicate', async () => {
    const file = path.join(os.tmpdir(), `history_${Date.now()}.json`);
    tmpFiles.push(file);
    await fs.writeJson(file, { channel: 'Veriova', topics: [] });

    expect(await addCoveredTopic('Voynich manuscript', { historyPath: file, coveredOn: '2026-12-13' })).toBe(true);
    expect(await addCoveredTopic('voynich  manuscript', { historyPath: file })).toBe(false);

    const saved = loadTopicHistory(file);
    expect(saved.topics).toHaveLength(1);
    expect(saved.topics[0]).toMatchObject({ title: 'Voynich manuscript', covered_on: '2026-12-13' });
  });
});
