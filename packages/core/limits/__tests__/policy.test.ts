import { describe, expect, it } from 'vitest';
import { infraCostUsd } from '../cost';
import {
  CAP_NAMES,
  CAP_SPECS,
  CapConfigError,
  capLabel,
  capNote,
  capWords,
  effectiveCaps,
  parseOverrides,
  readCaps,
  storedOverrides,
  USER_CAP_NAMES,
  WORKSPACE_CAP_NAMES,
} from '../policy';

describe('the caps of the install', () => {
  it('are the public defaults without any variable', () => {
    expect(readCaps({})).toEqual({
      infraUsdPerMonth: 2,
      sandboxHoursPerDay: 2,
      sandboxes: 4,
      turnMinutes: 10,
      jobMinutes: 15,
      turnsPerHour: 60,
      turnsPerDay: 300,
      sweepsPerHour: 1,
      jobRunsPerDay: 20,
      storageMb: 500,
      fileMb: 25,
      emailsPerDay: 20,
      webFetchesPerDay: 200,
      webSearchesPerTurn: 5,
      modelTokensPerDay: 2_000_000,
      signUpsPerDay: 200,
      infraUsdPerDayTotal: 100,
      cpuGuardPercent: 80,
      cpuGuardMinutes: 5,
    });
  });

  it('take each MADISON_CAP_* variable, and an empty one keeps the default', () => {
    const env = Object.fromEntries(CAP_NAMES.map((name, index) => [CAP_SPECS[name].env, ` ${index + 3} `]));
    const caps = readCaps(env);
    CAP_NAMES.forEach((name, index) => expect(caps[name]).toBe(index + 3));
    expect(readCaps({ MADISON_CAP_TURNS_PER_HOUR: '' }).turnsPerHour).toBe(60);
    expect(readCaps({ MADISON_CAP_INFRA_USD_PER_MONTH: '0.5' }).infraUsdPerMonth).toBe(0.5);
    expect(readCaps({ MADISON_CAP_TURNS_PER_HOUR: '0' }).turnsPerHour).toBe(0);
  });

  it('refuse a wrong value, naming the variable', () => {
    for (const [name, value] of [
      ['MADISON_CAP_TURNS_PER_HOUR', 'many'],
      ['MADISON_CAP_TURNS_PER_HOUR', '1.5'],
      ['MADISON_CAP_INFRA_USD_PER_MONTH', '-1'],
      ['MADISON_CAP_FILE_MB', 'Infinity'],
    ]) {
      expect(() => readCaps({ [name!]: value })).toThrow(CapConfigError);
      expect(() => readCaps({ [name!]: value })).toThrow(name!);
    }
  });

  it('name each variable once, all under MADISON_CAP_', () => {
    const names = CAP_NAMES.map((name) => CAP_SPECS[name].env);
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((name) => name.startsWith('MADISON_CAP_'))).toBe(true);
  });
});

describe('the caps of one workspace', () => {
  const base = readCaps({});

  it('are the install caps with valid overrides on top; global caps and bad values are ignored', () => {
    const caps = effectiveCaps(base, { turnsPerHour: 120, signUpsPerDay: 9999, jobRunsPerDay: -4, storageMb: 'x', unknown: 3 });
    expect(caps).toEqual({ ...base, turnsPerHour: 120 });
    expect(effectiveCaps(base, null)).toEqual(base);
    expect(storedOverrides([1, 2])).toEqual({});
  });

  it('staff may set any workspace cap, never a global one', () => {
    expect(parseOverrides({ turnsPerHour: '90', infraUsdPerMonth: 5 })).toEqual({ turnsPerHour: 90, infraUsdPerMonth: 5 });
    expect(() => parseOverrides({ signUpsPerDay: 1 })).toThrow(CapConfigError);
    expect(() => parseOverrides({ infraUsdPerDayTotal: 1 })).toThrow(CapConfigError);
    expect(() => parseOverrides({ turnsPerHour: 2.5 })).toThrow(CapConfigError);
    expect(() => parseOverrides('turnsPerHour=1')).toThrow(CapConfigError);
    expect(WORKSPACE_CAP_NAMES).not.toContain('cpuGuardPercent');
  });

  it("a workspace's own people may change only the model token cap", () => {
    expect(USER_CAP_NAMES).toEqual(['modelTokensPerDay']);
    expect(parseOverrides({ modelTokensPerDay: 5_000_000 }, USER_CAP_NAMES)).toEqual({ modelTokensPerDay: 5_000_000 });
    expect(() => parseOverrides({ turnsPerHour: 1000 }, USER_CAP_NAMES)).toThrow(CapConfigError);
  });

  it('read as a sentence', () => {
    expect(capLabel('turnsPerHour', 60)).toBe('60 chat turns per hour');
    expect(capLabel('infraUsdPerMonth', 2)).toBe('$2 of use per month');
    expect(capLabel('modelTokensPerDay', 2_000_000)).toBe('2,000,000 model tokens per day');
  });

  it('read in words that a person knows, one of a thing in the singular', () => {
    expect([1, 60, 1200].map((value) => capWords('turnsPerHour', value))).toEqual([
      '1 message an hour',
      '60 messages an hour',
      '1,200 messages an hour',
    ]);
    expect([1, 300].map((value) => capWords('turnsPerDay', value))).toEqual(['1 message a day', '300 messages a day']);
    expect([0.5, 1, 2].map((value) => capWords('sandboxHoursPerDay', value))).toEqual([
      '0.5 hours of agent time a day',
      '1 hour of agent time a day',
      '2 hours of agent time a day',
    ]);
    expect([1, 20].map((value) => capWords('jobRunsPerDay', value))).toEqual(['1 job a day', '20 jobs a day']);
    expect([1, 200].map((value) => capWords('webFetchesPerDay', value))).toEqual(['1 web page a day', '200 web pages a day']);
    expect(capWords('infraUsdPerMonth', 2)).toBe('$2 of use a month');
  });

  it('the token cap says on the admin page how cached input counts; the others have no note', () => {
    expect(capNote('modelTokensPerDay')).toBe('A cached input token counts as 0.1 token (its price is about a tenth).');
    expect(capNote('turnsPerHour')).toBeNull();
  });
});

describe('the cost model', () => {
  it('prices an hour awake at 25% busy on the basic instance near the plan figure', () => {
    // 1 GiB x 3600 s memory + 4 GB x 3600 s disk + (3600 s x 25% busy x 1/4 vCPU) of CPU.
    const day = infraCostUsd({ sandboxSeconds: 3600, cpuSeconds: 3600 * 0.25 * 0.25 });
    expect(day).toBeCloseTo(0.009 + 0.001008 + 0.0045, 6);
    expect(day * 30).toBeGreaterThan(0.4);
    expect(day * 30).toBeLessThan(0.5);
  });

  it('adds every resource and ignores negative or missing amounts', () => {
    expect(infraCostUsd({})).toBe(0);
    expect(infraCostUsd({ sandboxSeconds: -50, emails: Number.NaN })).toBe(0);
    expect(infraCostUsd({ emails: 1000 })).toBeCloseTo(0.35, 10);
    expect(infraCostUsd({ durableObjectRequests: 1_000_000 })).toBeCloseTo(0.15, 10);
    expect(infraCostUsd({ durableObjectSeconds: 1_000_000 / 0.128 })).toBeCloseTo(12.5, 6);
    expect(infraCostUsd({ r2ClassA: 1_000_000, r2ClassB: 1_000_000 })).toBeCloseTo(4.86, 10);
    expect(infraCostUsd({ queueOperations: 1_000_000, workflowSteps: 100_000 })).toBeCloseTo(1.2, 10);
  });

  it('makes $2 a month about 4 times a normal workspace', () => {
    const normalMonth = 30 * infraCostUsd({ sandboxSeconds: 3600, cpuSeconds: 225, emails: 1 });
    expect(2 / normalMonth).toBeGreaterThan(3);
    expect(2 / normalMonth).toBeLessThan(6);
  });
});
