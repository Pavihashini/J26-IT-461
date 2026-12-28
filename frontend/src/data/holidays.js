// Public holidays of Sri Lanka. 2026: Gazette Extraordinary 2438/22. 2027: Gazette Extraordinary 2493/05 (16 June 2026).
// Add the next year here when its gazette is published.
const PUBLIC_HOLIDAYS = {
  '2026-01-03': 'Duruthu Poya Day',
  '2026-01-15': 'Thai Pongal Day',
  '2026-02-01': 'Navam Poya Day',
  '2026-02-04': 'Independence Day',
  '2026-02-15': 'Maha Sivarathri Day',
  '2026-03-02': 'Medin Poya Day',
  '2026-03-21': 'Id-ul-Fitr (Ramazan)',
  '2026-04-01': 'Bak Poya Day',
  '2026-04-03': 'Good Friday',
  '2026-04-13': 'Day before Sinhala and Tamil New Year',
  '2026-04-14': 'Sinhala and Tamil New Year',
  '2026-05-01': 'Vesak Poya Day and May Day',
  '2026-05-02': 'Day after Vesak Poya Day',
  '2026-05-28': 'Id-ul-Adha (Hadji)',
  '2026-05-30': 'Adhi Poson Poya Day',
  '2026-06-29': 'Poson Poya Day',
  '2026-07-29': 'Esala Poya Day',
  '2026-08-26': 'Milad-un-Nabi',
  '2026-08-27': 'Nikini Poya Day',
  '2026-09-26': 'Binara Poya Day',
  '2026-10-25': 'Vap Poya Day',
  '2026-11-08': 'Deepavali',
  '2026-11-24': 'Il Poya Day',
  '2026-12-23': 'Unduvap Poya Day',
  '2026-12-25': 'Christmas Day',
  '2027-01-15': 'Thai Pongal Day',
  '2027-01-22': 'Duruthu Poya Day',
  '2027-02-04': 'Independence Day',
  '2027-02-20': 'Navam Poya Day',
  '2027-03-06': 'Maha Sivarathri Day',
  '2027-03-10': 'Id-ul-Fitr (Ramazan)',
  '2027-03-22': 'Medin Poya Day',
  '2027-03-26': 'Good Friday',
  '2027-04-13': 'Day before Sinhala and Tamil New Year',
  '2027-04-14': 'Sinhala and Tamil New Year',
  '2027-04-20': 'Bak Poya Day',
  '2027-05-01': 'May Day',
  '2027-05-17': 'Id-ul-Adha (Hadji)',
  '2027-05-19': 'Vesak Poya Day',
  '2027-05-20': 'Day after Vesak Poya Day',
  '2027-06-18': 'Poson Poya Day',
  '2027-07-18': 'Esala Poya Day',
  '2027-08-15': 'Milad-un-Nabi',
  '2027-08-16': 'Nikini Poya Day',
  '2027-09-15': 'Binara Poya Day',
  '2027-10-15': 'Vap Poya Day',
  '2027-10-28': 'Deepavali',
  '2027-11-13': 'Il Poya Day',
  '2027-12-13': 'Unduvap Poya Day',
  '2027-12-25': 'Christmas Day',
};
const YEARS = new Set(Object.keys(PUBLIC_HOLIDAYS).map((date) => date.slice(0, 4)));

// The training data marks only four days as "holiday or festival": 25 December, 1 January, 13 April and 14 April.
// Poya days and the other public holidays are normal days in that data, so the models must see them as normal days.
// 1 January is not a public holiday, but it is one of the four.
const MODEL_HOLIDAYS = new Set(['12-25', '01-01', '04-13', '04-14']);

export const hasHolidayList = (iso) => YEARS.has(String(iso).slice(0, 4));
export const holidayName = (iso) => PUBLIC_HOLIDAYS[iso] || (String(iso).slice(5) === '01-01' ? 'New Year\u2019s Day' : null);
export const countsAsHoliday = (iso) => MODEL_HOLIDAYS.has(String(iso).slice(5));
