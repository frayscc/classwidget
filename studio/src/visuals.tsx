import cleaning from './assets/illustrations/duty-cleaning.svg';
import groups from './assets/illustrations/duty-groups.svg';

import rules from './assets/illustrations/duty-rules.svg';

import records from './assets/illustrations/duty-records.svg';
import roster from './assets/illustrations/duty-roster.svg';
import schoolCalendar from './assets/illustrations/school-calendar.svg';
import calendar from './assets/illustrations/duty-calendar.svg';
import devices from './assets/illustrations/duty-devices.svg';
import admin from './assets/illustrations/duty-admin.svg';

import attendance from './assets/illustrations/attendance.svg';
import announcements from './assets/illustrations/announcements.svg';
import countdown from './assets/illustrations/countdown.svg';
import timetable from './assets/illustrations/timetable.svg';

const illustrations = {
  attendance,
  announcements,
  schoolCalendar,
  countdown,
  timetable,
  today: cleaning,
  groups,
  rules,
  records,
  roster,
  calendar,
  devices,
  admin,
};
const paths = {
  countdown: 'M9 2h6m-3 3V2m6 6 2-2M12 9v5l3 2M20 14a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  calendar: 'M3 5h18v16H3zM8 3v5m8-5v5M3 10h18M7 14h2m2 0h2m2 0h2M7 17h2m2 0h2',
  timetable: 'M3 4q5-1 9 2 4-3 9-2v15q-5-1-9 2-4-3-9-2ZM12 6v15M6 9l3 1m-3 3 3 1m6-4 3-1m-3 5 3-1',
  today: 'M4 5h16v16H4z M8 3v4m8-4v4M4 10h16M8 15l3 3 5-5',
  groups: 'M3 4h7v6H3zM14 4h7v6h-7zM3 14h7v6H3zM14 14h7v6h-7z',
  rules: 'M3 6h5m4 0h9M3 17h10m4 0h4M8 4h4v4H8zM13 15h4v4h-4z',
  records: 'M3 12a9 9 0 1 0 2-6L3 9m0-6v6h6m3-2v6l4 2',
  moon: 'M20 15A9 9 0 0 1 9 3 9 9 0 1 0 20 15Z',
  sun: 'M12 7a5 5 0 1 1-.01 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
};

export function Illustration({ page }: { page: keyof typeof illustrations }) {
  return <img className="art" src={illustrations[page]} alt="" aria-hidden="true" />;
}

export function BaselineIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
