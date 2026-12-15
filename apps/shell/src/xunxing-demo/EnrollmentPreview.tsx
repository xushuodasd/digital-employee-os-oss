import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { validatePersonalRecordsDefinition } from '../personal-apps/definition';
import { PersonalRecordsApp } from '../personal-apps/PersonalRecordsApp';
import {
  PersonalRecordVersionConflictError,
  type PersonalRecord,
  type PersonalRecordsCapability,
} from '../personal-apps/records';
import { appPrompt } from './scenarios';

const definition = validatePersonalRecordsDefinition({
  version: 1,
  kind: 'personal-records',
  title: '活动报名册',
  summary: '登记报名人，跟踪签到进度。',
  fields: [
    { key: 'name', label: '姓名', type: 'text', required: true },
    { key: 'event', label: '活动', type: 'text', required: true },
    { key: 'checked_in', label: '已签到', type: 'checkbox' },
  ],
});

// Scope is the current preview only. Resetting it drops the entire capability.
function previewRecords(): PersonalRecordsCapability {
  let id = 2;
  const rows: PersonalRecord[] = [
    { id: '1', version: 1, data: { name: '小禾', event: '白桦代码夜', checked_in: false } },
    { id: '2', version: 1, data: { name: '星野', event: '白桦代码夜', checked_in: true } },
  ];
  function locate(key: string, version: number) {
    const index = rows.findIndex((row) => row.id === key && row.version === version);
    if (index < 0) throw new PersonalRecordVersionConflictError();
    return index;
  }
  return {
    async list() {
      return rows.slice();
    },
    async create(data) {
      const record = { id: String(++id), version: 1, data };
      rows.unshift(record);
      return record;
    },
    async update(id, data, version) {
      const record = { id, version: version + 1, data };
      rows[locate(id, version)] = record;
      return record;
    },
    async remove(id, version) {
      rows.splice(locate(id, version), 1);
    },
  };
}

export function EnrollmentPreview() {
  const [records, setRecords] = useState(previewRecords);
  return (
    <>
      <div className="xd-panel xd-build">
        <div>
          <div className="xd-label">示例需求</div>
          <p>{appPrompt}</p>
        </div>
        <button className="xd-button" onClick={() => setRecords(previewRecords)}>
          <RotateCcw size={15} />
          重置预览
        </button>
      </div>
      <div className="xd-preview">
        <PersonalRecordsApp records={records} definition={definition} />
      </div>
    </>
  );
}
