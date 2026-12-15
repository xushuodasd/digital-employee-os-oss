INSERT INTO orgs (id, name, slug, plan, isolation_level)
VALUES
    ('00000000-0000-0000-0000-000000000001', 'Demo Org', 'demo', 'pro', 'L1'),
    ('00000000-0000-0000-0000-000000000010', 'Other Org', 'other', 'free', 'L1')
ON CONFLICT DO NOTHING;

INSERT INTO users (id, org_id, email, password_hash, display_name)
VALUES
    (
        '00000000-0000-0000-0000-000000000002',
        '00000000-0000-0000-0000-000000000001',
        'demo@deos.local',
        '$2a$10$06tQBQyOmJNVAjZAS8hrqeKl8wbQkfgy60H69ZYKTd3IGTTWXsQhS',
        'Demo Owner'
    ),
    (
        '00000000-0000-0000-0000-000000000003',
        '00000000-0000-0000-0000-000000000001',
        'viewer@deos.local',
        '$2a$10$d75WJH5l/tXR4nA8.5M1n.i4w/IRfwic1vuflDw8NxETsAu50C5.e',
        'Demo Viewer'
    ),
    (
        '00000000-0000-0000-0000-000000000011',
        '00000000-0000-0000-0000-000000000010',
        'other@deos.local',
        '$2a$10$Y84pRyF6gT1omh5BKubZwe6RPc7YX1qyTnxoH5ijXFEuYWE2WX9uK',
        'Other Owner'
    )
ON CONFLICT DO NOTHING;

INSERT INTO user_roles (user_id, role_id, org_id)
VALUES
    (
        '00000000-0000-0000-0000-000000000002',
        'owner',
        '00000000-0000-0000-0000-000000000001'
    ),
    (
        '00000000-0000-0000-0000-000000000003',
        'viewer',
        '00000000-0000-0000-0000-000000000001'
    ),
    (
        '00000000-0000-0000-0000-000000000011',
        'owner',
        '00000000-0000-0000-0000-000000000010'
    )
ON CONFLICT DO NOTHING;

INSERT INTO apps (id, name, version, type, category, icon, entry, permissions)
VALUES
    ('bid-radar', '标讯雷达', '1.0.0', 'native', 'sales', '/icons/bid-radar.svg', 'apps/bid-radar', ARRAY['bid.read', 'bid.export']),
    ('approval', '审批中心', '1.0.0', 'native', 'operations', '/icons/approval.svg', 'apps/approval', ARRAY['approval.read', 'approval.decide']),
    ('deck', 'Web PPT', '1.0.0', 'native', 'content', '/icons/deck.svg', 'apps/deck', ARRAY['deck.read', 'deck.write']),
    ('copilot', '对话 Copilot', '1.0.0', 'agent', 'ai', '/icons/copilot.svg', 'apps/copilot', ARRAY['ai.invoke', 'app.open']),
    ('agent-center', '员工中心', '1.0.0', 'native', 'ai', '/icons/agent-center.svg', 'apps/agent-center', ARRAY['agent.read', 'run.read']),
    ('ai-governance', 'AI 治理中心', '1.0.0', 'native', 'ai', '/icons/ai-governance.svg', 'apps/ai-governance', ARRAY['model.read', 'model.route', 'billing.read'])
ON CONFLICT DO NOTHING;
