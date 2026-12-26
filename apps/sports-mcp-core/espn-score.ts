export type EspnScore = string | number | { value?: number | string; displayValue?: string };

export function espnScoreValue(score: EspnScore | undefined): number {
  const value = typeof score === 'object' && score !== null ? score.value ?? score.displayValue : score;
  return value === undefined || value === null || String(value).trim() === '' ? NaN : Number(value);
}
