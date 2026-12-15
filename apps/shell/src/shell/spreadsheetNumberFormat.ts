const DAY_MS = 86_400_000;
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const BUILTIN_NUMBER_FORMATS: Readonly<Record<string, string | undefined>> = {
  9: '0%',
  10: '0.00%',
  14: 'm/d/yy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  18: 'h:mm AM/PM',
  19: 'h:mm:ss AM/PM',
  20: 'h:mm',
  21: 'h:mm:ss',
  22: 'm/d/yy h:mm',
  45: 'mm:ss',
};

export type NumberFormatter = (value: number) => string | undefined;

function dateFormatter(code: string, date1904: boolean): NumberFormatter | undefined {
  const tokens = code.match(/"[^"]*"|\\.|AM\/PM|[a-z]+|[-/. :,]+/gi) ?? [];
  if (tokens.join('') !== code) return;

  const fields = tokens
    .filter((token) => /^[a-z]/i.test(token))
    .map((token) => token.toLowerCase());
  const dateField = /^(?:yy|yyyy|d{1,2}|m{1,4}|h{1,2}|s{1,2}|am\/pm)$/;
  if (fields.length === 0 || fields.some((field) => !dateField.test(field))) return;

  const useTwelveHourClock = fields.includes('am/pm');
  let fieldIndex = 0;
  const parts = tokens.map((token) => {
    if (!/^[a-z]/i.test(token)) {
      return { literal: token.startsWith('"') ? token.slice(1, -1) : token.replace(/^\\/, '') };
    }

    const field = fields[fieldIndex]!;
    const previous = fields[fieldIndex - 1] ?? '';
    const next = fields[fieldIndex + 1] ?? '';
    fieldIndex++;
    // Excel uses m/mm for minutes after hours or before seconds.
    const isMinute = /^m{1,2}$/.test(field) && (/^h/.test(previous) || /^s/.test(next));
    return { field: isMinute ? field.replaceAll('m', 'n') : field };
  });

  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  return (value) => {
    if (value < 0 || value >= 3_000_000) return;
    const serialMilliseconds = Math.round(value * DAY_MS);
    const days = Math.floor(serialMilliseconds / DAY_MS);
    const elapsed = serialMilliseconds % DAY_MS;
    // Preserve Excel's fictitious leap day and align dates from 1 March onward.
    const leapDay = !date1904 && days === 60;
    const correctedDays = !date1904 && days >= 60 ? days - 1 : days;
    const date = new Date(epoch + correctedDays * DAY_MS + elapsed);
    const year = date.getUTCFullYear();
    if (year > 9999) return;
    const month = date.getUTCMonth() + 1;
    const day = leapDay ? 29 : date.getUTCDate();
    const hour = date.getUTCHours();
    const displayHour = useTwelveHourClock ? hour % 12 || 12 : hour;
    const pad = (unit: number, width = 2) => String(unit).padStart(width, '0');
    const rendered: Record<string, string> = {
      yyyy: pad(year, 4),
      yy: pad(year % 100),
      m: String(month),
      mm: pad(month),
      mmm: MONTH_NAMES[month - 1]!.slice(0, 3),
      mmmm: MONTH_NAMES[month - 1]!,
      d: String(day),
      dd: pad(day),
      h: String(displayHour),
      hh: pad(displayHour),
      n: String(date.getUTCMinutes()),
      nn: pad(date.getUTCMinutes()),
      s: String(date.getUTCSeconds()),
      ss: pad(date.getUTCSeconds()),
      'am/pm': hour < 12 ? 'AM' : 'PM',
    };
    return parts.map((part) => (part.field ? rendered[part.field] : part.literal)).join('');
  };
}

// Compile the common date, time and percentage masks once per workbook style.
// Other formats fall back to the stored number; this preview does not evaluate Excel formats.
export function compileNumberFormat(code: string, date1904: boolean): NumberFormatter | undefined {
  if (code.length > 128) return;
  const percentage = /^0(?:\.(0{0,10}#{0,10}))?( ?)%$/.exec(code);
  if (percentage) {
    const fraction = percentage[1] ?? '';
    const format = new Intl.NumberFormat('en-US', {
      style: 'percent',
      useGrouping: false,
      minimumFractionDigits: fraction.replaceAll('#', '').length,
      maximumFractionDigits: fraction.length,
    });
    return (value) => format.format(value).replace('%', `${percentage[2]}%`);
  }
  return dateFormatter(code, date1904);
}
