import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(import.meta.dirname, '..');
const vitrineExe = path.join(process.env.LOCALAPPDATA, 'Programs/Vitrine/vitrine.exe');
const releaseExe = path.join(root, 'desktop/target/release/classwidget.exe');
const exe = process.argv[2] || (existsSync(vitrineExe) ? vitrineExe : releaseExe);
const out = process.env.CLASSWIDGET_RENDER_OUTPUT || path.join(root, 'docs/phase08/054');
const profile = path.join(root, '.local', '08-render');
mkdirSync(profile, {recursive: true});
mkdirSync(out, {recursive: true});

const dutyPayload = {
  configured: true,
  date: '2026-12-14',
  isRestDay: false,
  today: {
    groupName: '第一组',
    leader: {actual: '张晨'},
    flexible: false,
    slots: [
      {area: '黑板', members: ['张晨', '李明']},
      {area: '地面', members: ['王芳', '周宇']},
      {area: '门窗', members: ['陈静', '赵磊']},
    ],
  },
  next: {label: '周二', groupName: '第二组'},
  skipRanking: [
    {name: '赵磊', count: 3},
    {name: '李明', count: 2},
    {name: '周宇', count: 1},
  ],
};

const dutyFlexiblePayload = {
  ...dutyPayload,
  today: {
    groupName: '第一组',
    leader: {actual: '张晨'},
    flexible: true,
    slots: [{area: '', members: ['张晨', '李明', '王芳', '周宇', '陈静', '赵磊']}],
  },
};

const attendancePayload = {
  configured: true,
  expectedCount: 45,
  presentCount: 43,
  marked: true,
  leaveCount: 1,
  lateCount: 1,
  entries: [
    {name: '陈一', status: 'leave', note: '病假'},
    {name: '林二', status: 'late', note: '早读迟到'},
  ],
  rankings: {
    daysCount: 14,
    late: [
      {name: '林二', count: 4},
      {name: '周宇', count: 2},
      {name: '赵磊', count: 1},
    ],
    leave: [
      {name: '陈一', count: 3},
      {name: '王芳', count: 2},
      {name: '李明', count: 1},
    ],
  },
};

const announcementPayload = {
  totalActive: 4,
  items: [
    {
      id: 'a1',
      title: '本周五下午召开期中家长会',
      body: '请各位同学周四放学前整理个人书桌与抽屉，值日小组按分工打扫卫生并保持教室整洁。',
      pinned: true,
      priority: 'important',
      endDate: '2026-12-20',
    },
    {
      id: 'a2',
      title: '图书馆借阅书籍集中归还',
      body: '请在本周三前交给图书委员统一清点。',
      pinned: false,
      priority: 'normal',
      endDate: '2026-12-18',
    },
    {
      id: 'a3',
      title: '冬季长跑集合时间调整为 07:25',
      body: '穿校服与运动鞋，提前到操场整队。',
      pinned: false,
      priority: 'urgent',
      endDate: '2026-12-19',
    },
    {
      id: 'a4',
      title: '周五社团活动教室变更通知',
      body: '科创社团改至实验楼三楼微机室。',
      pinned: false,
      priority: 'normal',
      endDate: '2026-12-21',
    },
  ],
};

function render(id, theme, w, h, settings, label) {
  const file = path.join(out, `${label}-${theme}-${w}x${h}.png`);
  const dim = n => n * 1910 / 27 - 6;
  const r = spawnSync(
    exe,
    ['render', path.join(root, 'dist'), id, '--size', `${dim(w)}x${dim(h)}`, '--scale', '1', '--settings', JSON.stringify({theme, ...settings}), '--out', file],
    {windowsHide: true, encoding: 'utf8', env: {...process.env, APPDATA: profile, CLASSWIDGET_DATA_DIR: profile}},
  );
  assert.equal(r.status, 0, r.stderr || r.stdout || String(r.error));
  const img = readFileSync(file);
  assert.equal(img.toString('ascii', 1, 4), 'PNG');
  assert.ok(Math.abs(img.readUInt32BE(16) - dim(w)) <= 1 && Math.abs(img.readUInt32BE(20) - dim(h)) <= 1);
  console.log(path.basename(file), img.readUInt32BE(16), img.readUInt32BE(20));
}

for (const theme of ['light', 'dark']) {
  render('duty', theme, 4, 2, {material: 'neutral', displayMode: 'today', _teaching: dutyFlexiblePayload}, 'duty-today-neutral');
  render('duty', theme, 4, 2, {material: 'colorful', displayMode: 'today', _teaching: dutyFlexiblePayload}, 'duty-today-colorful');
  render('duty', theme, 8, 4, {material: 'neutral', displayMode: 'today', _teaching: dutyPayload}, 'duty-today-neutral');
  render('duty', theme, 4, 2, {material: 'neutral', displayMode: 'skip_rank', _teaching: dutyPayload}, 'duty-skip-rank');
  render('duty', theme, 6, 4, {material: 'neutral', displayMode: 'skip_rank', _teaching: dutyPayload}, 'duty-skip-rank');
  render('duty', theme, 4, 2, {material: 'neutral', displayMode: 'today', _teaching: dutyPayload, _dutySkip: {digits: '01', feedback: ''}}, 'duty-keypad');

  render('attendance', theme, 4, 2, {registerMode: 'late_rank', _teaching: attendancePayload}, 'attendance-late-rank');
  render('attendance', theme, 4, 2, {registerMode: 'leave_rank', _teaching: attendancePayload}, 'attendance-leave-rank');
  render('attendance', theme, 6, 4, {registerMode: 'late_rank', _teaching: attendancePayload}, 'attendance-late-rank');
  render('attendance', theme, 6, 4, {registerMode: 'leave_rank', _teaching: attendancePayload}, 'attendance-leave-rank');

  render('announcement', theme, 8, 4, {_teaching: announcementPayload}, 'announcement');
}
