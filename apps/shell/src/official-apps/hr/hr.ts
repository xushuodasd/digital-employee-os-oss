import { newId } from '../../shell/id';

export const MAX_EMPLOYEES = 60;
export const MAX_POSITIONS = 30;
export const MAX_SEATS = 80;
export const MAX_ATTENDANCE = 160;
export const MAX_BADGES = 60;
export const MAX_APPLICANTS = 20;
export const MAX_REQUESTS = 60;

export const MAX_EMPLOYEE_NO = 20;
export const MAX_NAME = 30;
export const MAX_DEPARTMENT = 30;
export const MAX_POSITION_TITLE = 40;
export const MAX_EMPLOYEE_NOTE = 120;
export const MAX_SEAT_CODE = 12;
export const MAX_ZONE = 24;
export const MAX_ATTENDANCE_NOTE = 60;
export const MAX_BADGE_NUMBER = 20;
export const MAX_APPLICANT_SOURCE = 24;
export const MAX_RESUME = 1200;
export const MAX_RESUME_FILE_BYTES = 16 * 1024;
export const MAX_REQUEST_TITLE = 40;
export const MAX_PLACE = 40;
export const MAX_REQUEST_NOTE = 100;

export const employmentStatuses = ['active', 'onLeave', 'departed'] as const;
export type EmploymentStatus = (typeof employmentStatuses)[number];
export const employmentStatusLabels: Record<EmploymentStatus, string> = {
  active: '在职',
  onLeave: '休假',
  departed: '已离职',
};

export const positionStatuses = ['open', 'paused', 'closed'] as const;
export type PositionStatus = (typeof positionStatuses)[number];
export const positionStatusLabels: Record<PositionStatus, string> = {
  open: '招聘中',
  paused: '暂停',
  closed: '已关闭',
};

export const attendanceStatuses = ['present', 'late', 'leave', 'absent'] as const;
export type AttendanceStatus = (typeof attendanceStatuses)[number];
export const attendanceStatusLabels: Record<AttendanceStatus, string> = {
  present: '正常',
  late: '迟到',
  leave: '请假',
  absent: '缺勤',
};

export const applicantStages = ['new', 'screening', 'interview', 'offer', 'rejected'] as const;
export type ApplicantStage = (typeof applicantStages)[number];
export const applicantStageLabels: Record<ApplicantStage, string> = {
  new: '新收简历',
  screening: '初筛',
  interview: '面试',
  offer: '录用沟通',
  rejected: '未继续',
};

export const requestKinds = ['admin', 'travel'] as const;
export type RequestKind = (typeof requestKinds)[number];
export const requestKindLabels: Record<RequestKind, string> = {
  admin: '行政',
  travel: '出差',
};

export const requestStatuses = ['pending', 'approved', 'done', 'rejected'] as const;
export type RequestStatus = (typeof requestStatuses)[number];
export const requestStatusLabels: Record<RequestStatus, string> = {
  pending: '待审批',
  approved: '已批准',
  done: '已完成',
  rejected: '已驳回',
};

export type Employee = {
  id: string;
  employeeNo: string;
  name: string;
  department: string;
  position: string;
  status: EmploymentStatus;
  hiredOn: string;
  note: string;
};

export type Position = {
  id: string;
  title: string;
  department: string;
  headcount: number;
  status: PositionStatus;
};

export type Seat = {
  id: string;
  code: string;
  zone: string;
  employeeId: string;
};

export type AttendanceRecord = {
  id: string;
  employeeId: string;
  date: string;
  status: AttendanceStatus;
  note: string;
};

export type Badge = {
  id: string;
  employeeId: string;
  number: string;
  issuedOn: string;
  expiresOn: string;
};

export type Applicant = {
  id: string;
  name: string;
  positionId: string;
  source: string;
  stage: ApplicantStage;
  receivedOn: string;
  resume: string;
};

export type HrRequest = {
  id: string;
  employeeId: string;
  kind: RequestKind;
  title: string;
  startOn: string;
  endOn: string;
  destination: string;
  status: RequestStatus;
  note: string;
};

export type Desk = {
  version: 1;
  employees: Employee[];
  positions: Position[];
  seats: Seat[];
  attendance: AttendanceRecord[];
  badges: Badge[];
  applicants: Applicant[];
  requests: HrRequest[];
};

export type DeskTab =
  'overview' | 'employees' | 'recruiting' | 'seats' | 'attendance' | 'badges' | 'requests';

export const deskTabLabels: Record<DeskTab, string> = {
  overview: '总览',
  employees: '员工',
  recruiting: '招聘',
  seats: '工位',
  attendance: '考勤',
  badges: '工卡',
  requests: '申请',
};

export type DeskIssue = { key: string; tab: DeskTab; message: string };
type FieldErrors = Record<string, string>;

export function employeeSeat(desk: Desk, employeeId: string): Seat | undefined {
  return desk.seats.find((seat) => seat.employeeId === employeeId);
}

export function employeeName(desk: Desk, employeeId: string): string {
  return desk.employees.find((employee) => employee.id === employeeId)?.name ?? '未知员工';
}

export function employeeNo(desk: Desk, employeeId: string): string {
  return desk.employees.find((employee) => employee.id === employeeId)?.employeeNo ?? '';
}

export function positionTitle(desk: Desk, positionId: string): string {
  return desk.positions.find((position) => position.id === positionId)?.title ?? '未知职位';
}

export function identityKey(value: string): string {
  return value.trim().normalize('NFKC').toLocaleUpperCase('zh-CN');
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function datesOverlap(
  leftStart: string,
  leftEnd: string,
  rightStart: string,
  rightEnd: string,
): boolean {
  return leftStart <= rightEnd && rightStart <= leftEnd;
}

export type BadgeState = 'valid' | 'expiring' | 'expired';

export const badgeStateLabels: Record<BadgeState, string> = {
  valid: '有效',
  expiring: '30 天内到期',
  expired: '已过期',
};

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function badgeState(expiresOn: string, today = todayIso()): BadgeState {
  if (expiresOn < today) return 'expired';
  return expiresOn <= addDays(today, 30) ? 'expiring' : 'valid';
}

export function emptyDesk(): Desk {
  return {
    version: 1,
    employees: [],
    positions: [],
    seats: [],
    attendance: [],
    badges: [],
    applicants: [],
    requests: [],
  };
}

export function isDeskEmpty(desk: Desk): boolean {
  return (
    desk.employees.length === 0 &&
    desk.positions.length === 0 &&
    desk.seats.length === 0 &&
    desk.attendance.length === 0 &&
    desk.badges.length === 0 &&
    desk.applicants.length === 0 &&
    desk.requests.length === 0
  );
}

export function newEmployee(): Employee {
  return {
    id: newId(),
    employeeNo: '',
    name: '',
    department: '',
    position: '',
    status: 'active',
    hiredOn: todayIso(),
    note: '',
  };
}

export function newPosition(): Position {
  return { id: newId(), title: '', department: '', headcount: 1, status: 'open' };
}

export function newSeat(): Seat {
  return { id: newId(), code: '', zone: '', employeeId: '' };
}

export function newAttendance(): AttendanceRecord {
  return { id: newId(), employeeId: '', date: todayIso(), status: 'present', note: '' };
}

export function newBadge(): Badge {
  return { id: newId(), employeeId: '', number: '', issuedOn: todayIso(), expiresOn: '' };
}

export function newApplicant(): Applicant {
  return {
    id: newId(),
    name: '',
    positionId: '',
    source: '手工录入',
    stage: 'new',
    receivedOn: todayIso(),
    resume: '',
  };
}

export function newRequest(): HrRequest {
  return {
    id: newId(),
    employeeId: '',
    kind: 'travel',
    title: '',
    startOn: todayIso(),
    endOn: todayIso(),
    destination: '',
    status: 'pending',
    note: '',
  };
}

export function employeeErrors(desk: Desk, value: Employee): FieldErrors {
  const errors: FieldErrors = {};
  const employeeNo = value.employeeNo.trim();
  if (!employeeNo) errors.employeeNo = '请输入工号。';
  else if (employeeNo.length > MAX_EMPLOYEE_NO)
    errors.employeeNo = `工号最多 ${MAX_EMPLOYEE_NO} 个字符。`;
  else if (
    desk.employees.some(
      (other) => other.id !== value.id && identityKey(other.employeeNo) === identityKey(employeeNo),
    )
  )
    errors.employeeNo = `工号 ${employeeNo} 已被其他员工使用。`;

  if (!value.name.trim()) errors.name = '请输入员工姓名。';
  else if (value.name.trim().length > MAX_NAME) errors.name = `姓名最多 ${MAX_NAME} 个字符。`;
  if (!value.department.trim()) errors.department = '请填写部门。';
  else if (value.department.trim().length > MAX_DEPARTMENT)
    errors.department = `部门最多 ${MAX_DEPARTMENT} 个字符。`;
  if (!value.position.trim()) errors.position = '请填写职位。';
  else if (value.position.trim().length > MAX_POSITION_TITLE)
    errors.position = `职位最多 ${MAX_POSITION_TITLE} 个字符。`;
  if (!employmentStatuses.includes(value.status)) errors.status = '请选择有效的在职状态。';
  if (!isCalendarDate(value.hiredOn)) errors.hiredOn = '请选择有效的入职日期。';
  if (value.note.length > MAX_EMPLOYEE_NOTE) errors.note = `备注最多 ${MAX_EMPLOYEE_NOTE} 个字符。`;
  return errors;
}

export function positionErrors(desk: Desk, value: Position): FieldErrors {
  const errors: FieldErrors = {};
  const title = value.title.trim();
  if (!title) errors.title = '请输入职位名称。';
  else if (title.length > MAX_POSITION_TITLE)
    errors.title = `职位名称最多 ${MAX_POSITION_TITLE} 个字符。`;
  else if (
    desk.positions.some(
      (other) =>
        other.id !== value.id &&
        identityKey(other.title) === identityKey(title) &&
        identityKey(other.department) === identityKey(value.department.trim()),
    )
  )
    errors.title = `「${value.department.trim() || '未填部门'}」已存在同名职位。`;
  if (!value.department.trim()) errors.department = '请填写所属部门。';
  else if (value.department.trim().length > MAX_DEPARTMENT)
    errors.department = `部门最多 ${MAX_DEPARTMENT} 个字符。`;
  if (!Number.isSafeInteger(value.headcount) || value.headcount < 1 || value.headcount > 99)
    errors.headcount = '招聘人数须为 1 至 99 之间的整数。';
  if (!positionStatuses.includes(value.status)) errors.status = '请选择有效的职位状态。';
  return errors;
}

export function seatErrors(desk: Desk, value: Seat): FieldErrors {
  const errors: FieldErrors = {};
  const code = value.code.trim();
  if (!code) errors.code = '请输入工位编号。';
  else if (code.length > MAX_SEAT_CODE) errors.code = `工位编号最多 ${MAX_SEAT_CODE} 个字符。`;
  else if (
    desk.seats.some(
      (other) => other.id !== value.id && identityKey(other.code) === identityKey(code),
    )
  )
    errors.code = `工位编号 ${code} 已存在。`;
  if (value.zone.length > MAX_ZONE) errors.zone = `区域最多 ${MAX_ZONE} 个字符。`;
  if (value.employeeId) {
    if (!desk.employees.some((employee) => employee.id === value.employeeId))
      errors.employeeId = '请选择有效的员工。';
    else {
      const occupied = desk.seats.find(
        (other) => other.id !== value.id && other.employeeId === value.employeeId,
      );
      if (occupied) errors.employeeId = `该员工已分配至工位 ${occupied.code}。`;
    }
  }
  return errors;
}

export function attendanceErrors(desk: Desk, value: AttendanceRecord): FieldErrors {
  const errors: FieldErrors = {};
  if (!desk.employees.some((employee) => employee.id === value.employeeId))
    errors.employeeId = '请选择有效的员工。';
  if (!isCalendarDate(value.date)) errors.date = '请选择有效的考勤日期。';
  if (!attendanceStatuses.includes(value.status)) errors.status = '请选择有效的考勤状态。';
  if (value.note.length > MAX_ATTENDANCE_NOTE)
    errors.note = `备注最多 ${MAX_ATTENDANCE_NOTE} 个字符。`;
  if (
    isCalendarDate(value.date) &&
    desk.attendance.some(
      (other) =>
        other.id !== value.id && other.employeeId === value.employeeId && other.date === value.date,
    )
  )
    errors.date = `该员工在 ${value.date} 已有考勤记录。`;
  return errors;
}

export function badgeErrors(desk: Desk, value: Badge): FieldErrors {
  const errors: FieldErrors = {};
  if (!desk.employees.some((employee) => employee.id === value.employeeId))
    errors.employeeId = '请选择有效的员工。';
  const number = value.number.trim();
  if (!number) errors.number = '请输入工卡编号。';
  else if (number.length > MAX_BADGE_NUMBER)
    errors.number = `工卡编号最多 ${MAX_BADGE_NUMBER} 个字符。`;
  else if (
    desk.badges.some(
      (other) => other.id !== value.id && identityKey(other.number) === identityKey(number),
    )
  )
    errors.number = `工卡编号 ${number} 已存在。`;
  if (!isCalendarDate(value.issuedOn)) errors.issuedOn = '请选择有效的签发日期。';
  if (!isCalendarDate(value.expiresOn)) errors.expiresOn = '请选择有效的到期日期。';
  else if (isCalendarDate(value.issuedOn) && value.expiresOn < value.issuedOn)
    errors.expiresOn = '到期日期不能早于签发日期。';
  return errors;
}

export function applicantErrors(desk: Desk, value: Applicant): FieldErrors {
  const errors: FieldErrors = {};
  if (!value.name.trim()) errors.name = '请输入应聘者姓名。';
  else if (value.name.trim().length > MAX_NAME) errors.name = `姓名最多 ${MAX_NAME} 个字符。`;
  if (!desk.positions.some((position) => position.id === value.positionId))
    errors.positionId = '请选择有效的应聘职位。';
  if (value.source.length > MAX_APPLICANT_SOURCE)
    errors.source = `来源最多 ${MAX_APPLICANT_SOURCE} 个字符。`;
  if (!applicantStages.includes(value.stage)) errors.stage = '请选择有效的招聘阶段。';
  if (!isCalendarDate(value.receivedOn)) errors.receivedOn = '请选择有效的收到日期。';
  if (value.resume.length > MAX_RESUME) errors.resume = `简历摘录最多 ${MAX_RESUME} 个字符。`;
  return errors;
}

export function requestErrors(desk: Desk, value: HrRequest): FieldErrors {
  const errors: FieldErrors = {};
  if (!desk.employees.some((employee) => employee.id === value.employeeId))
    errors.employeeId = '请选择有效的员工。';
  if (!requestKinds.includes(value.kind)) errors.kind = '请选择有效的申请类型。';
  if (!value.title.trim()) errors.title = '请输入申请事由。';
  else if (value.title.trim().length > MAX_REQUEST_TITLE)
    errors.title = `申请事由最多 ${MAX_REQUEST_TITLE} 个字符。`;
  if (!isCalendarDate(value.startOn)) errors.startOn = '请选择有效的开始日期。';
  if (!isCalendarDate(value.endOn)) errors.endOn = '请选择有效的结束日期。';
  else if (isCalendarDate(value.startOn) && value.endOn < value.startOn)
    errors.endOn = '结束日期不能早于开始日期。';
  if (value.kind === 'travel' && !value.destination.trim())
    errors.destination = '出差申请请填写目的地。';
  else if (value.destination.length > MAX_PLACE)
    errors.destination = `地点最多 ${MAX_PLACE} 个字符。`;
  if (!requestStatuses.includes(value.status)) errors.status = '请选择有效的申请状态。';
  if (value.note.length > MAX_REQUEST_NOTE) errors.note = `备注最多 ${MAX_REQUEST_NOTE} 个字符。`;

  if (value.status !== 'rejected' && isCalendarDate(value.startOn) && isCalendarDate(value.endOn)) {
    const conflict = desk.requests.find(
      (other) =>
        other.id !== value.id &&
        other.employeeId === value.employeeId &&
        other.status !== 'rejected' &&
        isCalendarDate(other.startOn) &&
        isCalendarDate(other.endOn) &&
        datesOverlap(value.startOn, value.endOn, other.startOn, other.endOn),
    );
    if (conflict)
      errors.startOn = `与「${conflict.title}」（${conflict.startOn} 至 ${conflict.endOn}）时间重叠。`;
  }
  return errors;
}

function appendIssues(
  issues: DeskIssue[],
  tab: DeskTab,
  key: string,
  label: string,
  errors: FieldErrors,
) {
  for (const [field, message] of Object.entries(errors))
    issues.push({ key: `${key}:${field}`, tab, message: `${label}：${message}` });
}

function appendDuplicateIds(
  issues: DeskIssue[],
  tab: DeskTab,
  label: string,
  items: readonly { id: string }[],
) {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id))
      issues.push({
        key: `duplicate:${tab}:${item.id}`,
        tab,
        message: `${label}存在重复记录标识，请删除后重新录入。`,
      });
    seen.add(item.id);
  }
}

export function validateDesk(desk: Desk): DeskIssue[] {
  const issues: DeskIssue[] = [];
  if (desk.employees.length > MAX_EMPLOYEES)
    issues.push({
      key: 'limit:employees',
      tab: 'employees',
      message: `员工记录最多保存 ${MAX_EMPLOYEES} 条。`,
    });
  if (desk.positions.length > MAX_POSITIONS)
    issues.push({
      key: 'limit:positions',
      tab: 'recruiting',
      message: `职位记录最多保存 ${MAX_POSITIONS} 条。`,
    });
  if (desk.seats.length > MAX_SEATS)
    issues.push({
      key: 'limit:seats',
      tab: 'seats',
      message: `工位记录最多保存 ${MAX_SEATS} 条。`,
    });
  if (desk.attendance.length > MAX_ATTENDANCE)
    issues.push({
      key: 'limit:attendance',
      tab: 'attendance',
      message: `考勤记录最多保存 ${MAX_ATTENDANCE} 条。`,
    });
  if (desk.badges.length > MAX_BADGES)
    issues.push({
      key: 'limit:badges',
      tab: 'badges',
      message: `工卡记录最多保存 ${MAX_BADGES} 条。`,
    });
  if (desk.applicants.length > MAX_APPLICANTS)
    issues.push({
      key: 'limit:applicants',
      tab: 'recruiting',
      message: `应聘记录最多保存 ${MAX_APPLICANTS} 条。`,
    });
  if (desk.requests.length > MAX_REQUESTS)
    issues.push({
      key: 'limit:requests',
      tab: 'requests',
      message: `申请记录最多保存 ${MAX_REQUESTS} 条。`,
    });

  appendDuplicateIds(issues, 'employees', '员工', desk.employees);
  appendDuplicateIds(issues, 'recruiting', '职位', desk.positions);
  appendDuplicateIds(issues, 'seats', '工位', desk.seats);
  appendDuplicateIds(issues, 'attendance', '考勤', desk.attendance);
  appendDuplicateIds(issues, 'badges', '工卡', desk.badges);
  appendDuplicateIds(issues, 'recruiting', '应聘', desk.applicants);
  appendDuplicateIds(issues, 'requests', '申请', desk.requests);

  for (const employee of desk.employees)
    appendIssues(
      issues,
      'employees',
      `employee:${employee.id}`,
      `员工「${employee.name || employee.employeeNo || '未命名'}」`,
      employeeErrors(desk, employee),
    );
  for (const position of desk.positions)
    appendIssues(
      issues,
      'recruiting',
      `position:${position.id}`,
      `职位「${position.title || '未命名'}」`,
      positionErrors(desk, position),
    );
  for (const seat of desk.seats)
    appendIssues(
      issues,
      'seats',
      `seat:${seat.id}`,
      `工位「${seat.code || '未命名'}」`,
      seatErrors(desk, seat),
    );
  for (const attendance of desk.attendance)
    appendIssues(
      issues,
      'attendance',
      `attendance:${attendance.id}`,
      `考勤「${employeeName(desk, attendance.employeeId)} · ${attendance.date || '未定日期'}」`,
      attendanceErrors(desk, attendance),
    );
  for (const badge of desk.badges)
    appendIssues(
      issues,
      'badges',
      `badge:${badge.id}`,
      `工卡「${badge.number || '未命名'}」`,
      badgeErrors(desk, badge),
    );
  for (const applicant of desk.applicants)
    appendIssues(
      issues,
      'recruiting',
      `applicant:${applicant.id}`,
      `应聘记录「${applicant.name || '未命名'}」`,
      applicantErrors(desk, applicant),
    );
  for (const request of desk.requests)
    appendIssues(
      issues,
      'requests',
      `request:${request.id}`,
      `申请「${request.title || '未命名'}」`,
      requestErrors(desk, request),
    );
  return issues;
}

export function deskFingerprint(desk: Desk): string {
  return JSON.stringify({
    version: desk.version,
    employees: desk.employees.map((value) => ({ ...value })),
    positions: desk.positions.map((value) => ({ ...value })),
    seats: desk.seats.map((value) => ({ ...value })),
    attendance: desk.attendance.map((value) => ({ ...value })),
    badges: desk.badges.map((value) => ({ ...value })),
    applicants: desk.applicants.map((value) => ({ ...value })),
    requests: desk.requests.map((value) => ({ ...value })),
  });
}

export function sameDesk(left: Desk, right: Desk | null): boolean {
  return right !== null && deskFingerprint(left) === deskFingerprint(right);
}

/* ------------------------------------------------------------------ */
/* Local sample data (fictional, no real personal information)         */
/* ------------------------------------------------------------------ */

export function sampleDesk(): Desk {
  return {
    version: 1,
    employees: [
      {
        id: 'sample-employee-lin',
        employeeNo: 'DEMO-001',
        name: '示例·林澄',
        department: '研发部',
        position: '前端工程师',
        status: 'active',
        hiredOn: '2024-03-11',
        note: '',
      },
      {
        id: 'sample-employee-zhou',
        employeeNo: 'DEMO-002',
        name: '示例·周岚',
        department: '综合部',
        position: '行政专员',
        status: 'active',
        hiredOn: '2023-08-01',
        note: '',
      },
      {
        id: 'sample-employee-song',
        employeeNo: 'DEMO-003',
        name: '示例·宋杉',
        department: '研发部',
        position: '测试工程师',
        status: 'onLeave',
        hiredOn: '2022-05-16',
        note: '示例休假记录，至 2026-12-10。',
      },
    ],
    positions: [
      {
        id: 'sample-position-fe',
        title: '前端工程师',
        department: '研发部',
        headcount: 2,
        status: 'open',
      },
      {
        id: 'sample-position-admin',
        title: '行政专员',
        department: '综合部',
        headcount: 1,
        status: 'paused',
      },
    ],
    seats: [
      { id: 'sample-seat-a01', code: 'A-01', zone: '3F 东区', employeeId: 'sample-employee-lin' },
      { id: 'sample-seat-a02', code: 'A-02', zone: '3F 东区', employeeId: 'sample-employee-zhou' },
      { id: 'sample-seat-b01', code: 'B-01', zone: '3F 西区', employeeId: '' },
    ],
    attendance: [
      {
        id: 'sample-attendance-1',
        employeeId: 'sample-employee-lin',
        date: '2026-12-01',
        status: 'present',
        note: '',
      },
      {
        id: 'sample-attendance-2',
        employeeId: 'sample-employee-lin',
        date: '2026-12-02',
        status: 'late',
        note: '示例：交通延误，09:18 到岗。',
      },
      {
        id: 'sample-attendance-3',
        employeeId: 'sample-employee-zhou',
        date: '2026-12-01',
        status: 'present',
        note: '',
      },
      {
        id: 'sample-attendance-4',
        employeeId: 'sample-employee-song',
        date: '2026-12-02',
        status: 'leave',
        note: '示例：年假。',
      },
    ],
    badges: [
      {
        id: 'sample-badge-1',
        employeeId: 'sample-employee-lin',
        number: 'DEMO-B1001',
        issuedOn: '2025-01-06',
        expiresOn: '2027-01-05',
      },
      {
        id: 'sample-badge-2',
        employeeId: 'sample-employee-zhou',
        number: 'DEMO-B1002',
        issuedOn: '2024-02-19',
        expiresOn: '2026-11-30',
      },
    ],
    applicants: [
      {
        id: 'sample-applicant-1',
        name: '示例·应聘者甲',
        positionId: 'sample-position-fe',
        source: '示例内推',
        stage: 'screening',
        receivedOn: '2026-11-28',
        resume:
          '示例简历摘录（虚构，仅用于本地演示）\n经历：2021—2024 年参与内部工具前端开发。\n技能：TypeScript、组件测试。\n说明：以上为演示文本，不代表真实候选人。',
      },
      {
        id: 'sample-applicant-2',
        name: '示例·应聘者乙',
        positionId: 'sample-position-admin',
        source: '示例招聘网站',
        stage: 'new',
        receivedOn: '2026-12-02',
        resume: '示例简历摘录（虚构）：行政服务与活动支持经历，待人工查看原件。',
      },
    ],
    requests: [
      {
        id: 'sample-request-1',
        employeeId: 'sample-employee-lin',
        kind: 'travel',
        title: '客户现场支持',
        startOn: '2026-12-15',
        endOn: '2026-12-17',
        destination: '东区客户现场',
        status: 'approved',
        note: '示例行程，待人工确认。',
      },
      {
        id: 'sample-request-2',
        employeeId: 'sample-employee-zhou',
        kind: 'admin',
        title: '办公用品集中领用',
        startOn: '2026-12-08',
        endOn: '2026-12-09',
        destination: '行政库房',
        status: 'pending',
        note: '',
      },
      {
        id: 'sample-request-3',
        employeeId: 'sample-employee-song',
        kind: 'travel',
        title: '测试环境联调',
        startOn: '2026-12-08',
        endOn: '2026-12-09',
        destination: '研发中心',
        status: 'done',
        note: '',
      },
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Filtered views                                                      */
/* ------------------------------------------------------------------ */

function matchesQuery(query: string, values: readonly string[]): boolean {
  const needle = identityKey(query);
  if (!needle) return true;
  return values.some((value) => identityKey(value).includes(needle));
}

export type EmployeeFilter = {
  query: string;
  department: string;
  status: '' | EmploymentStatus;
};

export function filterEmployees(desk: Desk, filter: EmployeeFilter): Employee[] {
  return desk.employees
    .filter(
      (employee) =>
        (!filter.department || employee.department === filter.department) &&
        (!filter.status || employee.status === filter.status) &&
        matchesQuery(filter.query, [
          employee.employeeNo,
          employee.name,
          employee.department,
          employee.position,
        ]),
    )
    .sort((left, right) => left.employeeNo.localeCompare(right.employeeNo, 'zh-CN'));
}

export function departmentsOf(desk: Desk): string[] {
  return [...new Set(desk.employees.map((employee) => employee.department).filter(Boolean))].sort(
    (left, right) => left.localeCompare(right, 'zh-CN'),
  );
}

export type ApplicantFilter = {
  positionId: string;
  stage: '' | ApplicantStage;
  query: string;
};

export function filterApplicants(desk: Desk, filter: ApplicantFilter): Applicant[] {
  return desk.applicants
    .filter(
      (applicant) =>
        (!filter.positionId || applicant.positionId === filter.positionId) &&
        (!filter.stage || applicant.stage === filter.stage) &&
        matchesQuery(filter.query, [
          applicant.name,
          applicant.source,
          positionTitle(desk, applicant.positionId),
        ]),
    )
    .sort(
      (left, right) =>
        right.receivedOn.localeCompare(left.receivedOn) ||
        left.name.localeCompare(right.name, 'zh-CN'),
    );
}

export type SeatFilter = { zone: string; occupancy: '' | 'occupied' | 'vacant' };

export function filterSeats(desk: Desk, filter: SeatFilter): Seat[] {
  return desk.seats
    .filter(
      (seat) =>
        (!filter.zone || seat.zone === filter.zone) &&
        (!filter.occupancy ||
          (filter.occupancy === 'occupied' ? Boolean(seat.employeeId) : !seat.employeeId)),
    )
    .sort((left, right) => left.code.localeCompare(right.code, 'zh-CN'));
}

export function zonesOf(desk: Desk): string[] {
  return [...new Set(desk.seats.map((seat) => seat.zone).filter(Boolean))].sort((left, right) =>
    left.localeCompare(right, 'zh-CN'),
  );
}

export type AttendanceFilter = {
  from: string;
  to: string;
  employeeId: string;
  status: '' | AttendanceStatus;
};

export function filterAttendance(desk: Desk, filter: AttendanceFilter): AttendanceRecord[] {
  return desk.attendance
    .filter(
      (record) =>
        (!filter.from || record.date >= filter.from) &&
        (!filter.to || record.date <= filter.to) &&
        (!filter.employeeId || record.employeeId === filter.employeeId) &&
        (!filter.status || record.status === filter.status),
    )
    .sort(
      (left, right) =>
        right.date.localeCompare(left.date) ||
        employeeNo(desk, left.employeeId).localeCompare(
          employeeNo(desk, right.employeeId),
          'zh-CN',
        ),
    );
}

export type BadgeFilter = { query: string; state: '' | BadgeState };

export function filterBadges(desk: Desk, filter: BadgeFilter, today = todayIso()): Badge[] {
  return desk.badges
    .filter(
      (badge) =>
        (!filter.state || badgeState(badge.expiresOn, today) === filter.state) &&
        matchesQuery(filter.query, [
          badge.number,
          employeeName(desk, badge.employeeId),
          employeeNo(desk, badge.employeeId),
        ]),
    )
    .sort((left, right) => left.expiresOn.localeCompare(right.expiresOn));
}

export type RequestFilter = {
  kind: '' | RequestKind;
  status: '' | RequestStatus;
  employeeId: string;
};

export function filterRequests(desk: Desk, filter: RequestFilter): HrRequest[] {
  return desk.requests
    .filter(
      (request) =>
        (!filter.kind || request.kind === filter.kind) &&
        (!filter.status || request.status === filter.status) &&
        (!filter.employeeId || request.employeeId === filter.employeeId),
    )
    .sort(
      (left, right) =>
        right.startOn.localeCompare(left.startOn) || left.title.localeCompare(right.title, 'zh-CN'),
    );
}

/* ------------------------------------------------------------------ */
/* CSV export                                                          */
/* ------------------------------------------------------------------ */

function csvCell(value: string | number): string {
  let text = String(value);
  // Keep spreadsheet programs from evaluating user text as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvDocument(
  headers: readonly string[],
  rows: readonly (readonly (string | number)[])[],
): string {
  const lines = [headers, ...rows].map((row) => row.map(csvCell).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

export function csvFileName(label: string, date = todayIso()): string {
  return `人事-${label}-${date}.csv`;
}

export function employeesCsv(desk: Desk, rows: readonly Employee[]): string {
  return csvDocument(
    ['工号', '姓名', '部门', '职位', '在职状态', '入职日期', '工位', '备注'],
    rows.map((employee) => [
      employee.employeeNo,
      employee.name,
      employee.department,
      employee.position,
      employmentStatusLabels[employee.status],
      employee.hiredOn,
      employeeSeat(desk, employee.id)?.code ?? '',
      employee.note,
    ]),
  );
}

export function positionsCsv(rows: readonly Position[]): string {
  return csvDocument(
    ['职位名称', '所属部门', '招聘人数', '职位状态'],
    rows.map((position) => [
      position.title,
      position.department,
      position.headcount,
      positionStatusLabels[position.status],
    ]),
  );
}

export function applicantsCsv(desk: Desk, rows: readonly Applicant[]): string {
  return csvDocument(
    ['姓名', '应聘职位', '来源', '阶段', '收到日期', '简历摘录'],
    rows.map((applicant) => [
      applicant.name,
      positionTitle(desk, applicant.positionId),
      applicant.source,
      applicantStageLabels[applicant.stage],
      applicant.receivedOn,
      applicant.resume,
    ]),
  );
}

export function seatsCsv(desk: Desk, rows: readonly Seat[]): string {
  return csvDocument(
    ['工位编号', '区域', '占用员工', '工号'],
    rows.map((seat) => [
      seat.code,
      seat.zone,
      seat.employeeId ? employeeName(desk, seat.employeeId) : '空闲',
      seat.employeeId ? employeeNo(desk, seat.employeeId) : '',
    ]),
  );
}

export function attendanceCsv(desk: Desk, rows: readonly AttendanceRecord[]): string {
  return csvDocument(
    ['日期', '员工', '工号', '考勤状态', '备注'],
    rows.map((record) => [
      record.date,
      employeeName(desk, record.employeeId),
      employeeNo(desk, record.employeeId),
      attendanceStatusLabels[record.status],
      record.note,
    ]),
  );
}

export function badgesCsv(desk: Desk, rows: readonly Badge[], today = todayIso()): string {
  return csvDocument(
    ['工卡编号', '员工', '工号', '签发日期', '到期日期', '工卡状态'],
    rows.map((badge) => [
      badge.number,
      employeeName(desk, badge.employeeId),
      employeeNo(desk, badge.employeeId),
      badge.issuedOn,
      badge.expiresOn,
      badgeStateLabels[badgeState(badge.expiresOn, today)],
    ]),
  );
}

export function requestsCsv(desk: Desk, rows: readonly HrRequest[]): string {
  return csvDocument(
    ['类型', '事由', '员工', '开始日期', '结束日期', '地点', '申请状态', '备注'],
    rows.map((request) => [
      requestKindLabels[request.kind],
      request.title,
      employeeName(desk, request.employeeId),
      request.startOn,
      request.endOn,
      request.destination,
      requestStatusLabels[request.status],
      request.note,
    ]),
  );
}

/* ------------------------------------------------------------------ */
/* Persisted payload decoding                                          */
/* ------------------------------------------------------------------ */

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function boundedText(value: unknown, max: number, optional = false): value is string {
  return typeof value === 'string' && value.length <= max && (optional || value.trim().length > 0);
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

function isEmployeeRef(value: unknown): value is string {
  return value === '' || validId(value);
}

function isHeadcount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 99;
}

function decodeEmployee(value: unknown): Employee | null {
  if (
    !record(value) ||
    !validId(value.id) ||
    !boundedText(value.employeeNo, MAX_EMPLOYEE_NO) ||
    !boundedText(value.name, MAX_NAME) ||
    !boundedText(value.department, MAX_DEPARTMENT) ||
    !boundedText(value.position, MAX_POSITION_TITLE) ||
    !oneOf(value.status, employmentStatuses) ||
    !isCalendarDate(value.hiredOn) ||
    !boundedText(value.note, MAX_EMPLOYEE_NOTE, true)
  )
    return null;
  return {
    id: value.id,
    employeeNo: value.employeeNo,
    name: value.name,
    department: value.department,
    position: value.position,
    status: value.status,
    hiredOn: value.hiredOn,
    note: value.note,
  };
}

function decodePosition(value: unknown): Position | null {
  if (
    !record(value) ||
    !validId(value.id) ||
    !boundedText(value.title, MAX_POSITION_TITLE) ||
    !boundedText(value.department, MAX_DEPARTMENT) ||
    !isHeadcount(value.headcount) ||
    !oneOf(value.status, positionStatuses)
  )
    return null;
  return {
    id: value.id,
    title: value.title,
    department: value.department,
    headcount: value.headcount,
    status: value.status,
  };
}

function decodeSeat(value: unknown): Seat | null {
  if (
    !record(value) ||
    !validId(value.id) ||
    !boundedText(value.code, MAX_SEAT_CODE) ||
    !boundedText(value.zone, MAX_ZONE, true) ||
    !isEmployeeRef(value.employeeId)
  )
    return null;
  return { id: value.id, code: value.code, zone: value.zone, employeeId: value.employeeId };
}

function decodeAttendance(value: unknown): AttendanceRecord | null {
  if (
    !record(value) ||
    !validId(value.id) ||
    !validId(value.employeeId) ||
    !isCalendarDate(value.date) ||
    !oneOf(value.status, attendanceStatuses) ||
    !boundedText(value.note, MAX_ATTENDANCE_NOTE, true)
  )
    return null;
  return {
    id: value.id,
    employeeId: value.employeeId,
    date: value.date,
    status: value.status,
    note: value.note,
  };
}

function decodeBadge(value: unknown): Badge | null {
  if (
    !record(value) ||
    !validId(value.id) ||
    !validId(value.employeeId) ||
    !boundedText(value.number, MAX_BADGE_NUMBER) ||
    !isCalendarDate(value.issuedOn) ||
    !isCalendarDate(value.expiresOn)
  )
    return null;
  return {
    id: value.id,
    employeeId: value.employeeId,
    number: value.number,
    issuedOn: value.issuedOn,
    expiresOn: value.expiresOn,
  };
}

function decodeApplicant(value: unknown): Applicant | null {
  if (
    !record(value) ||
    !validId(value.id) ||
    !boundedText(value.name, MAX_NAME) ||
    !validId(value.positionId) ||
    !boundedText(value.source, MAX_APPLICANT_SOURCE, true) ||
    !oneOf(value.stage, applicantStages) ||
    !isCalendarDate(value.receivedOn) ||
    !boundedText(value.resume, MAX_RESUME, true)
  )
    return null;
  return {
    id: value.id,
    name: value.name,
    positionId: value.positionId,
    source: value.source,
    stage: value.stage,
    receivedOn: value.receivedOn,
    resume: value.resume,
  };
}

function decodeRequest(value: unknown): HrRequest | null {
  if (
    !record(value) ||
    !validId(value.id) ||
    !validId(value.employeeId) ||
    !oneOf(value.kind, requestKinds) ||
    !boundedText(value.title, MAX_REQUEST_TITLE) ||
    !isCalendarDate(value.startOn) ||
    !isCalendarDate(value.endOn) ||
    !boundedText(value.destination, MAX_PLACE, true) ||
    !oneOf(value.status, requestStatuses) ||
    !boundedText(value.note, MAX_REQUEST_NOTE, true)
  )
    return null;
  return {
    id: value.id,
    employeeId: value.employeeId,
    kind: value.kind,
    title: value.title,
    startOn: value.startOn,
    endOn: value.endOn,
    destination: value.destination,
    status: value.status,
    note: value.note,
  };
}

function decodeList<T extends { id: string }>(
  value: unknown,
  max: number,
  decode: (item: unknown) => T | null,
): T[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  const items: T[] = [];
  for (const item of value) {
    const decoded = decode(item);
    if (!decoded) return null;
    items.push(decoded);
  }
  if (new Set(items.map((item) => item.id)).size !== items.length) return null;
  return items;
}

export function decodeDesk(data: Record<string, unknown>): Desk {
  if (!Object.keys(data).length) return emptyDesk();
  const { version, employees, positions, seats, attendance, badges, applicants, requests } = data;
  if (version !== 1) throw new Error('无法读取此版本的人事记录，请重新加载。');

  const decodedEmployees = decodeList(employees, MAX_EMPLOYEES, decodeEmployee);
  const decodedPositions = decodeList(positions, MAX_POSITIONS, decodePosition);
  const decodedSeats = decodeList(seats, MAX_SEATS, decodeSeat);
  const decodedAttendance = decodeList(attendance, MAX_ATTENDANCE, decodeAttendance);
  const decodedBadges = decodeList(badges, MAX_BADGES, decodeBadge);
  const decodedApplicants = decodeList(applicants, MAX_APPLICANTS, decodeApplicant);
  const decodedRequests = decodeList(requests, MAX_REQUESTS, decodeRequest);
  if (
    !decodedEmployees ||
    !decodedPositions ||
    !decodedSeats ||
    !decodedAttendance ||
    !decodedBadges ||
    !decodedApplicants ||
    !decodedRequests
  )
    throw new Error('无法读取已保存的人事记录，请重新加载。');

  const desk: Desk = {
    version: 1,
    employees: decodedEmployees,
    positions: decodedPositions,
    seats: decodedSeats,
    attendance: decodedAttendance,
    badges: decodedBadges,
    applicants: decodedApplicants,
    requests: decodedRequests,
  };
  if (validateDesk(desk).length)
    throw new Error('已保存的人事记录存在重复、失效引用或日期冲突，请重新加载。');
  return desk;
}
