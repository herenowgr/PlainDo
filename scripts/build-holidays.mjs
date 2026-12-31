// SPDX-License-Identifier: MIT
// Rebuilds src/calendar/holidays.json and its license file from the installed date-holidays version. Run it before each App release.
import { readFileSync, writeFileSync } from 'node:fs';
import Holidays from 'date-holidays';

const root = new URL('../', import.meta.url);
const { version } = JSON.parse(readFileSync(new URL('node_modules/date-holidays/package.json', root), 'utf8'));
const first = new Date().getUTCFullYear() - 1;
const years = [first, first + 6];
// The source lists only a few holidays of India and gives Sri Lanka's full moon holidays the same date every year.
// https://github.com/commenthol/date-holidays/issues/137 and https://github.com/commenthol/date-holidays/issues/528
const incomplete = new Set(['IN', 'LK']);
const day = 86_400_000;

const countries = {};
for (const [code, name] of Object.entries(new Holidays().getCountries('en'))) {
  if (incomplete.has(code)) continue;
  const source = new Holidays(code);
  source.setTimezone('UTC');
  const names = {};
  for (let year = years[0]; year <= years[1]; year++) {
    for (const holiday of source.getHolidays(year) || []) {
      if (holiday.type !== 'public' && holiday.type !== 'bank') continue;
      const start = holiday.date.slice(0, 10);
      const length = Math.max(1, Math.ceil((holiday.end - holiday.start) / day));
      const entry = length > 1 ? `${start}/${length}` : start;
      const dates = names[holiday.name] ??= [];
      if (!dates.includes(entry)) dates.push(entry);
    }
  }
  if (Object.keys(names).length) countries[code] = { name, holidays: names };
}

const data = {
  source: `date-holidays ${version}, https://github.com/commenthol/date-holidays, by commenthol and contributors, based largely on Wikipedia`,
  license: 'CC BY-SA 4.0, https://creativecommons.org/licenses/by-sa/4.0/',
  changes: 'Reduced to national public and bank holidays and converted to dates for PlainDo.',
  years, countries,
};
const lines = Object.entries(countries).map(([code, country]) => `${JSON.stringify(code)}:${JSON.stringify(country)}`);
const { countries: _countries, ...head } = data;
writeFileSync(new URL('src/calendar/holidays.json', root),
  `${JSON.stringify(head).slice(0, -1)},"countries":{\n${lines.join(',\n')}\n}}\n`);
writeFileSync(new URL('src/calendar/holidays.LICENSE.txt', root),
  readFileSync(new URL('node_modules/date-holidays/LICENSE', root), 'utf8').replace(/\r\n/g, '\n'));
console.log(`date-holidays ${version}: ${lines.length} countries, ${years.join('–')}`);
