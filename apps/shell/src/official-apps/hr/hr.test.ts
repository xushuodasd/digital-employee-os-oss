import { describe, expect, it } from 'vitest';
import {
  attendanceErrors,
  badgeErrors,
  badgeState,
  csvDocument,
  decodeDesk,
  employeeErrors,
  filterApplicants,
  filterAttendance,
  filterBadges,
  filterEmployees,
  requestErrors,
  sampleDesk,
  seatErrors,
  validateDesk,
  type Desk,
} from './hr';

function clone(desk: Desk): Desk {
  return JSON.parse(JSON.stringify(desk)) as Desk;
}

function decoded(desk: Desk) {
  return decodeDesk(JSON.parse(JSON.stringify(desk)) as Record<string, unknown>);
}

describe('人事记录数据模型', () => {
  it('opens an empty record and accepts the fictional local sample unchanged', () => {
    expect(decodeDesk({})).toEqual({
      version: 1,
      employees: [],
      positions: [],
      seats: [],
      attendance: [],
      badges: [],
      applicants: [],
      requests: [],
    });
    const sample = sampleDesk();
    expect(validateDesk(sample)).toEqual([]);
    expect(decoded(sample)).toEqual(sample);
    expect(sample.employees.every((employee) => employee.name.startsWith('示例'))).toBe(true);
    expect(sample.applicants.every((applicant) => applicant.name.startsWith('示例'))).toBe(true);
  });

  it('rejects duplicate employee identity on the persisted payload', () => {
    const desk = clone(sampleDesk());
    desk.employees[1]!.employeeNo = ' demo-001 ';
    expect(() => decoded(desk)).toThrow('已保存的人事记录存在重复');
    expect(Object.values(employeeErrors(desk, desk.employees[1]!))[0]).toContain(
      '已被其他员工使用',
    );
  });

  it('rejects broken references and overlapping request dates in persisted data', () => {
    const missing = clone(sampleDesk());
    missing.seats[0]!.employeeId = 'missing-employee';
    expect(() => decoded(missing)).toThrow('已保存的人事记录存在重复');

    const overlap = clone(sampleDesk());
    overlap.requests.push({
      id: 'sample-request-overlap',
      employeeId: 'sample-employee-lin',
      kind: 'travel',
      title: '重叠行程',
      startOn: '2026-12-16',
      endOn: '2026-12-18',
      destination: '北区',
      status: 'approved',
      note: '',
    });
    expect(() => decoded(overlap)).toThrow('已保存的人事记录存在重复');
  });

  it('flags duplicate seats, duplicate attendance dates and invalid badge dates', () => {
    const desk = clone(sampleDesk());
    desk.seats.push({
      id: 'sample-seat-dup',
      code: 'a-01',
      zone: '3F 东区',
      employeeId: 'sample-employee-lin',
    });
    expect(Object.values(seatErrors(desk, desk.seats[3]!))).toEqual(
      expect.arrayContaining([expect.stringContaining('工位编号 a-01 已存在')]),
    );

    desk.attendance.push({
      id: 'sample-attendance-dup',
      employeeId: 'sample-employee-lin',
      date: '2026-12-01',
      status: 'present',
      note: '',
    });
    expect(Object.values(attendanceErrors(desk, desk.attendance[4]!))).toEqual(
      expect.arrayContaining([expect.stringContaining('已有考勤记录')]),
    );

    desk.badges.push({
      id: 'sample-badge-bad',
      employeeId: 'sample-employee-lin',
      number: 'DEMO-B1001',
      issuedOn: '2026-05-01',
      expiresOn: '2026-04-01',
    });
    expect(Object.values(badgeErrors(desk, desk.badges[2]!))).toEqual(
      expect.arrayContaining([expect.stringContaining('到期日期不能早于签发日期')]),
    );
  });

  it('reports overlapping requests with the conflicting range', () => {
    const desk = clone(sampleDesk());
    const candidate = {
      id: 'sample-request-new',
      employeeId: 'sample-employee-lin',
      kind: 'travel' as const,
      title: '临时出差',
      startOn: '2026-12-17',
      endOn: '2026-12-18',
      destination: '北区',
      status: 'pending' as const,
      note: '',
    };
    expect(requestErrors(desk, candidate).startOn).toContain('2026-12-15 至 2026-12-17');
  });
});

describe('筛选与导出', () => {
  it('filters employees by identity, department and status', () => {
    const desk = sampleDesk();
    expect(
      filterEmployees(desk, { query: 'demo-002', department: '', status: '' }).map(
        (employee) => employee.name,
      ),
    ).toEqual(['示例·周岚']);
    expect(
      filterEmployees(desk, { query: '', department: '研发部', status: 'active' }).map(
        (employee) => employee.employeeNo,
      ),
    ).toEqual(['DEMO-001']);
    expect(
      filterEmployees(desk, { query: '测试', department: '', status: 'onLeave' }).map(
        (employee) => employee.name,
      ),
    ).toEqual(['示例·宋杉']);
  });

  it('filters attendance by date range and applicants by stage', () => {
    const desk = sampleDesk();
    expect(
      filterAttendance(desk, {
        from: '2026-12-02',
        to: '2026-12-02',
        employeeId: '',
        status: '',
      }).map((record) => record.employeeId),
    ).toEqual(['sample-employee-lin', 'sample-employee-song']);
    expect(
      filterApplicants(desk, {
        positionId: 'sample-position-fe',
        stage: 'screening',
        query: '',
      }).map((applicant) => applicant.name),
    ).toEqual(['示例·应聘者甲']);
  });

  it('derives badge states and filters expiring cards against a fixed day', () => {
    const desk = sampleDesk();
    expect(badgeState('2026-12-04', '2026-12-04')).toBe('expiring');
    expect(badgeState('2026-12-03', '2026-12-04')).toBe('expired');
    expect(badgeState('2027-01-05', '2026-12-04')).toBe('valid');
    expect(
      filterBadges(desk, { query: '', state: 'expired' }, '2026-12-04').map(
        (badge) => badge.number,
      ),
    ).toEqual(['DEMO-B1002']);
  });

  it('writes escaped CSV with a BOM and neutralises formula-like text', () => {
    const csv = csvDocument(
      ['名称', '备注'],
      [
        ['正常', '含,"引号"\n换行'],
        ['=SUM(A1)', '+86 100'],
      ],
    );
    expect(csv.startsWith('﻿名称,备注\r\n')).toBe(true);
    expect(csv).toContain('正常,"含,""引号""\n换行"');
    expect(csv).toContain("'=SUM(A1),'+86 100");
  });
});
