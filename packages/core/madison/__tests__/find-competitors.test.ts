import { describe, expect, it } from 'vitest';
import { findCompetitors } from '../find-competitors';
import { keyword } from './keyword-fixtures';

const PATTERN = String.raw`^rival:\s*(.+?)\s*\[[^\]]+\]$`;
const competitorGroup = (brand: string, region: string) => `Rival: ${brand} [${region}]`;

describe('findCompetitors', () => {
  it('reads the brand of each competitor ad group, then adds the known ones, each once whatever its case', () => {
    const keywords = [
      keyword({ adGroupName: competitorGroup('Tailspin ', 'US') }),
      keyword({ adGroupName: competitorGroup('Fabrikam Bikes', 'DE') }),
      keyword({ adGroupName: competitorGroup('tailspin', 'DE').toLowerCase() }),
      keyword({ adGroupName: 'Generic city bikes [US]' }),
      keyword({ adGroupName: null }),
    ];
    expect(findCompetitors({ keywords, known: ['Contoso', 'TAILSPIN'], adGroupPattern: PATTERN })).toEqual([
      'TAILSPIN',
      'Fabrikam Bikes',
      'Contoso',
    ]);
  });

  it('reads no ad group without a pattern: only the known competitors count', () => {
    const keywords = [keyword({ adGroupName: competitorGroup('Tailspin', 'US') })];
    expect(findCompetitors({ keywords, known: ['Contoso'], adGroupPattern: null })).toEqual(['Contoso']);
  });

  it("reads the brand with the company's own pattern", () => {
    const keywords = [keyword({ adGroupName: 'vs Tailspin (US)' }), keyword({ adGroupName: 'Brand terms' })];
    expect(findCompetitors({ keywords, known: [], adGroupPattern: String.raw`^vs (.+) \(` })).toEqual(['Tailspin']);
  });
});
