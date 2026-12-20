import { stripCitations } from '../src/utils/stripCitations';

describe('stripCitations', () => {
  it('removes citation tags and keeps the sentence', () => {
    expect(stripCitations('<cite index="1-1">Eko Atlantic</cite>, <cite index="5-1,5-2">Maitama</cite>.')).toBe(
      'Eko Atlantic, Maitama.',
    );
  });

  it('leaves other text alone', () => {
    const text = '## 1. Ikoyi\n\nPrices < ₦5M and > ₦1M, see <https://example.com>.';
    expect(stripCitations(text)).toBe(text);
  });
});
