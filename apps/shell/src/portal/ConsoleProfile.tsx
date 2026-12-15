import { ArrowRight, Building2, Mail, Network, ShieldCheck, UserRound } from 'lucide-react';
import type { ApiUser } from '../api/client';
import { roleLabel } from '../session/roles';
import { followPortalLink } from './routes';
import './account-profile.css';

export function ConsoleProfile({ user }: { user: ApiUser }) {
  const name = user.displayName?.trim();
  const usesEmail = !name || name === user.email;

  return (
    <>
      <section className="portal-console-panel" aria-labelledby="profile-account">
        <h2 id="profile-account">当前账号</h2>
        <div className="account-profile-identity">
          <span className="account-profile-avatar" aria-hidden="true">
            <UserRound size={21} strokeWidth={1.65} />
          </span>
          <div className="account-profile-info">
            {!usesEmail && <p className="account-profile-name">{name}</p>}
            <dl className="account-profile-email">
              <dt>
                <Mail size={14} aria-hidden="true" /> 邮箱
              </dt>
              <dd>{user.email}</dd>
            </dl>
          </div>
        </div>
      </section>
      <section className="portal-console-panel" aria-labelledby="profile-org">
        <h2 id="profile-org">组织与权限</h2>
        <dl className="account-profile-details">
          <div>
            <dt>
              <Building2 size={16} aria-hidden="true" /> 组织
            </dt>
            <dd>{user.orgName?.trim() || user.orgId}</dd>
          </div>
          <div>
            <dt>
              <ShieldCheck size={16} aria-hidden="true" /> 角色
            </dt>
            <dd>{roleLabel(user.roles)}</dd>
          </div>
          {user.department?.trim() && (
            <div>
              <dt>
                <Network size={16} aria-hidden="true" /> 部门
              </dt>
              <dd>{user.department}</dd>
            </div>
          )}
        </dl>
        <div className="account-profile-actions">
          <a
            className="portal-console-button is-primary"
            href="/console"
            onClick={followPortalLink}
          >
            进入控制台 <ArrowRight size={16} aria-hidden="true" />
          </a>
        </div>
      </section>
    </>
  );
}
