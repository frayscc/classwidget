import { useEffect, useRef, useState } from 'react';
import {
  ClipboardCheck,
  BookOpen,
  Megaphone,
  CalendarDays,
  CalendarCheck,
  CalendarRange,
  Clock3,
  UsersRound,
  LayoutGrid,
  History,
  SlidersHorizontal,
  Monitor,
  School,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  X,
} from 'lucide-react';
import brand from './assets/classwidget.png';
import type { Page } from './main';

const icons = {
  attendance: ClipboardCheck,
  announcements: Megaphone,
  today: CalendarCheck,
  groups: LayoutGrid,
  records: History,
  rules: SlidersHorizontal,
  timetable: BookOpen,
  calendar: CalendarDays,
  countdown: Clock3,
  roster: UsersRound,
  devices: Monitor,
  admin: School,
  schoolCalendar: CalendarRange,
};
type Props = {
  page: Page;
  names: Record<Page, string>;
  hasClass: boolean;
  admin: boolean;
  editable: boolean;
  disabled: boolean;
  user?: string;
  role: string;
  drafts: Partial<Record<Page, boolean>>;
  collapsed: boolean;
  toggle: () => void;
  select: (page: Page) => void;
};

export function Navigation({
  page,
  names,
  hasClass,
  admin,
  editable,
  disabled,
  user,
  role,
  drafts,
  collapsed,
  toggle,
  select,
}: Props) {
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 1099px)').matches);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const mq = matchMedia('(max-width: 1099px)');
    const resize = () => {
      dialog.current?.close();
      setOpen(false);
      setMobile(mq.matches);
    };
    mq.addEventListener('change', resize);
    return () => mq.removeEventListener('change', resize);
  }, []);
  const sections: [string, Page[]][] = [];
  if (hasClass) {
    sections.push(
      ['教学安排', ['timetable', 'calendar', 'countdown']],
      ['值日管理', ['today', 'groups', 'records', 'rules']],
      [
        '班级管理',
        editable
          ? ['attendance', 'announcements', 'roster', 'devices']
          : ['attendance', 'announcements', 'roster'],
      ],
    );
  }
  if (admin) sections.push(['学校', ['admin', 'schoolCalendar']]);
  const compact = collapsed && !mobile;
  const links = (
    <div className="cw-sidebar">
      <div className="cw-logo">
        <img alt="ClassWidget" src={brand} />
        <span>ClassWidget</span>
        {mobile && (
          <button
            className="icon-btn"
            aria-label="关闭导航"
            onClick={() => dialog.current?.close()}
          >
            <X size={20} />
          </button>
        )}
      </div>
      <nav aria-label="教学管理">
        {sections.map(([name, items]) => (
          <div role="group" key={name} aria-label={name}>
            <div className="cw-section">{name}</div>
            {items.map((item) => {
              const Icon = icons[item];
              return (
                <button
                  key={item}
                  aria-label={names[item]}
                  title={names[item] + (drafts[item] ? ' · 有草稿' : '')}
                  disabled={disabled}
                  aria-current={page === item ? 'page' : undefined}
                  onClick={() => {
                    dialog.current?.close();
                    select(item);
                  }}
                >
                  <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
                  <span>{names[item]}</span>
                  {drafts[item] && <i aria-label="有草稿" />}
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="cw-person">
        {user && (
          <div className="cw-identity" title={user + ' · ' + role}>
            <strong>{user}</strong>
            <span>{role}</span>
          </div>
        )}
        {!mobile && (
          <button
            aria-label={compact ? '展开导航' : '收起导航'}
            aria-expanded={!compact}
            className="icon-btn"
            title={compact ? '展开导航' : '收起导航'}
            onClick={toggle}
          >
            {compact ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}
          </button>
        )}
      </div>
    </div>
  );
  if (!mobile) return <aside>{links}</aside>;
  return (
    <>
      <button
        className="cw-menu icon-btn"
        aria-label="展开导航"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        <Menu size={22} />
      </button>
      <dialog
        className="cw-drawer"
        ref={dialog}
        onClose={() => setOpen(false)}
        aria-label="功能导航"
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
      >
        {links}
      </dialog>
    </>
  );
}
