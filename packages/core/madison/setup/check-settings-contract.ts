import type { NextRuns } from './contract';

/** What an owner of a hosted workspace sets for the checks (Settings). The browser loads this file, so it imports types only. */

/** When a sweep runs, as the page can show it: a whole hour. `off`: it does not run. `own`: a schedule that the page cannot show. */
export type DailyTime = { hour: number } | 'off' | 'own';
/** `day`: 0 is Sunday, as in a cron. */
export type WeeklyTime = { day: number; hour: number } | 'off' | 'own';

/** What an ad account usually spends a day, in its currency. The money limits of the checks are shares of it. */
export interface UsualSpend {
  customerId: string;
  currency: string;
  amount: number;
  /** `account`: Madison worked it out from the account's spend. `person`: someone set it. `default`: Madison does not know it yet. */
  from: 'account' | 'person' | 'default';
  /** Some alerts still have the limits of the number before. */
  waits: boolean;
}

export interface CheckSettings {
  spend: UsualSpend[];
  times: { timeZone: string; daily: DailyTime; weekly: WeeklyTime };
  nextRuns: NextRuns;
  /** Some of Madison's alerts at Zernio may not have these settings: a save stopped, or an ad account is chosen again. */
  alertsBehind: boolean;
}

/** The answer of the page's route: only an owner changes them. */
export type CheckSettingsAnswer = CheckSettings & { canChange: boolean };

/** What the page sends: only what the person changed. */
export interface CheckSettingsChange {
  times?: { timeZone?: string; dailyHour?: number; weekly?: { day: number; hour: number } };
  /** Brings the alerts that are behind to the stored settings. */
  alerts?: true;
}

export type CheckSettingsSave = CheckSettingsChange & { seen: string };

/** What a save would do with Madison's own alerts at Zernio, by name. `kept`: a person changed them, so they stay. */
export interface AlertChanges {
  change: string[];
  kept: string[];
  /** Zernio closes the open alerts of the changed ones: they look for something else now. */
  closes: boolean;
  /** Alerts that Zernio does not take on their ad account now: they stay as they are. */
  refused: string[];
  /** What exactly would change. The save sends it back as `seen`, and is refused when the alerts are other ones by then. */
  version: string;
}

/** `saved` false: Zernio stopped before every alert was changed. `old`: the alerts that still have the settings of before. */
export interface CheckSettingsSaved {
  saved: boolean;
  changed: number;
  old: string[];
  kept: string[];
  problem: string | null;
  settings: CheckSettings;
}
