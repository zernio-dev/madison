// libs/constants/countries.ts
//
// ISO 3166-1 alpha-2 country codes for ad-targeting / audience pickers. We store
// just the codes (compact) and derive display names at runtime via
// `Intl.DisplayNames`, so there's no hand-maintained name table to drift.
// `countryName('US')` -> "United States". Falls back to the raw code if the
// runtime can't resolve it.

export const COUNTRY_CODES: string[] = [
  'AD','AE','AF','AG','AI','AL','AM','AO','AQ','AR','AS','AT','AU','AW','AX','AZ',
  'BA','BB','BD','BE','BF','BG','BH','BI','BJ','BL','BM','BN','BO','BQ','BR','BS','BT','BV','BW','BY','BZ',
  'CA','CC','CD','CF','CG','CH','CI','CK','CL','CM','CN','CO','CR','CU','CV','CW','CX','CY','CZ',
  'DE','DJ','DK','DM','DO','DZ',
  'EC','EE','EG','EH','ER','ES','ET',
  'FI','FJ','FK','FM','FO','FR',
  'GA','GB','GD','GE','GF','GG','GH','GI','GL','GM','GN','GP','GQ','GR','GS','GT','GU','GW','GY',
  'HK','HM','HN','HR','HT','HU',
  'ID','IE','IL','IM','IN','IO','IQ','IR','IS','IT',
  'JE','JM','JO','JP',
  'KE','KG','KH','KI','KM','KN','KP','KR','KW','KY','KZ',
  'LA','LB','LC','LI','LK','LR','LS','LT','LU','LV','LY',
  'MA','MC','MD','ME','MF','MG','MH','MK','ML','MM','MN','MO','MP','MQ','MR','MS','MT','MU','MV','MW','MX','MY','MZ',
  'NA','NC','NE','NF','NG','NI','NL','NO','NP','NR','NU','NZ',
  'OM',
  'PA','PE','PF','PG','PH','PK','PL','PM','PN','PR','PS','PT','PW','PY',
  'QA',
  'RE','RO','RS','RU','RW',
  'SA','SB','SC','SD','SE','SG','SH','SI','SJ','SK','SL','SM','SN','SO','SR','SS','ST','SV','SX','SY','SZ',
  'TC','TD','TF','TG','TH','TJ','TK','TL','TM','TN','TO','TR','TT','TV','TW','TZ',
  'UA','UG','UM','US','UY','UZ',
  'VA','VC','VE','VG','VI','VN','VU',
  'WF','WS',
  'YE','YT',
  'ZA','ZM','ZW',
];

// Cache one DisplayNames instance; constructing it per call is wasteful.
let _display: Intl.DisplayNames | null | undefined;
function displayNames(): Intl.DisplayNames | null {
  if (_display !== undefined) return _display;
  try {
    _display = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    _display = null;
  }
  return _display;
}

/** Human-readable country name for an alpha-2 code (or alias/name), falling back to the input. */
export function countryName(code: string): string {
  const trimmed = code.trim();
  if (!trimmed) return code;
  const resolved = resolveCountryCode(trimmed) ?? trimmed.toUpperCase();
  const dn = displayNames();
  if (!dn) return code;
  try {
    return dn.of(resolved) || code;
  } catch {
    return code;
  }
}

/** Countries whose English name takes "the" in a sentence, beyond the names that say so themselves (United, Republic, Islands, Territories). */
const NAMES_WITH_THE = new Set(['NL', 'PH', 'BS', 'GM', 'KM', 'MV', 'SC', 'VA']);

/** The country's name as it reads inside a sentence: "the United States", "the Netherlands", "Spain". */
export function countryNameInSentence(code: string): string {
  const name = countryName(code);
  if (name === code) return name;
  const withThe = NAMES_WITH_THE.has(code.toUpperCase()) || /^United |Republic$|Islands$|Territor(y|ies)$/.test(name);
  return withThe ? `the ${name}` : name;
}

/** All countries as { code, name }, sorted by name — ready for a picker. */
export function countryOptions(): { code: string; name: string }[] {
  return COUNTRY_CODES
    .map((code) => ({ code, name: countryName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const CODE_SET = new Set([...COUNTRY_CODES, 'XK']);

// Aliases Intl.DisplayNames doesn't resolve. Keys are uppercased user input.
const COUNTRY_ALIASES: Record<string, string> = {
  'USA': 'US',
  'UNITED STATES OF AMERICA': 'US',
  'UK': 'GB',
  'GREAT BRITAIN': 'GB',
  'ENGLAND': 'GB',
  'UAE': 'AE',
  'SOUTH KOREA': 'KR',
  'NORTH KOREA': 'KP',
  'RUSSIA': 'RU',
  'VIETNAM': 'VN',
  'CZECH REPUBLIC': 'CZ',
  'HOLLAND': 'NL',
  'THE NETHERLANDS': 'NL',
  'TURKEY': 'TR',
  'IVORY COAST': 'CI',
  "COTE D'IVOIRE": 'CI',
  "CÔTE D'IVOIRE": 'CI',
  'KOSOVO': 'XK',
};

// Lazy reverse map of uppercased English display name -> code ("CANADA" -> CA),
// so users typing full country names still resolve without a hand-kept table.
let _nameToCode: Map<string, string> | undefined;
function nameToCode(): Map<string, string> {
  if (_nameToCode) return _nameToCode;
  _nameToCode = new Map();
  const dn = displayNames();
  for (const code of CODE_SET) {
    let name = '';
    try {
      name = dn?.of(code) ?? '';
    } catch {
      name = '';
    }
    if (name && name !== code) _nameToCode.set(name.toUpperCase(), code);
  }
  return _nameToCode;
}

/**
 * Resolve an ISO 3166-1 alpha-2 code, full English country name ("Angola"), or common alias ("UK", "USA")
 * into its canonical uppercase alpha-2 code, or null when unrecognised.
 */
export function resolveCountryCode(input: string | null | undefined): string | null {
  if (!input) return null;
  const upper = input.trim().toUpperCase();
  if (!upper) return null;
  if (CODE_SET.has(upper)) return upper;
  return COUNTRY_ALIASES[upper] ?? nameToCode().get(upper) ?? null;
}

/**
 * Parse a comma-separated country input ("US, Canada, usa") into ISO 3166-1
 * alpha-2 codes. Accepts codes (any case), English country names, and common
 * aliases (USA, UK, UAE…). Ad platforms hard-reject non-alpha-2 values (Meta:
 * `(#100) Invalid country code` fails the WHOLE request), so anything
 * unresolvable comes back in `invalid` for the caller to surface instead of
 * being sent upstream.
 */
export function parseCountryCodesInput(raw: string): { codes: string[]; invalid: string[] } {
  const codes: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const token of raw.split(',')) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const code = resolveCountryCode(trimmed);
    if (!code) {
      invalid.push(trimmed);
    } else if (!seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }
  return { codes, invalid };
}
