const ROLE_LABELS: Record<string, string> = {
  owner: '所有者',
  admin: '管理员',
  manager: '经理',
  member: '成员',
  viewer: '只读成员',
  auditor: '审计员',
  sysadmin: '系统管理员',
  secadmin: '安全管理员',
  auditadmin: '审计管理员',
};

export function roleLabel(roles: string[]): string {
  const labels = roles.map((role) => ROLE_LABELS[role] ?? role);
  return labels.length > 0 ? labels.join(' / ') : '成员';
}

export function canReadAudit(roles: string[]): boolean {
  return roles.some(
    (role) => role === 'owner' || role === 'admin' || role === 'auditor' || role === 'auditadmin',
  );
}
