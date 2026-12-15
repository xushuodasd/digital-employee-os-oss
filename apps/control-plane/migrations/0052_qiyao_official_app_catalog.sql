INSERT INTO apps (
    id, name, version, type, category, entry, permissions, distribution,
    tagline, summary, publisher, status, plan, highlights, steps, data_access
)
VALUES
    (
        'official-presentation', 'PPT 生成器', '1.0.0', 'native', 'content',
        'apps/official-presentation', ARRAY['app.open', 'deck.read', 'deck.write'], 'builtin',
        '从汇报材料生成可编辑的 PowerPoint 文稿',
        '使用主题与汇报材料创建初稿，逐页编辑、排序和预览。组织权限决定是否可保存修改，支持导出 PPTX。',
        'DEOS', 'published', 'free',
        ARRAY['从汇报材料生成大纲', '编辑页面与演讲备注', '导出可编辑的 PPTX'],
        '[{"title":"整理材料","detail":"输入汇报主题和要点，生成演示初稿"},{"title":"调整和导出","detail":"编辑页面和顺序，保存后导出 PPTX"}]'::jsonb,
        ARRAY['组织演示文稿', '根据账号权限保存文稿']
    ),
    (
        'official-quote', '方案报价生成器', '1.0.0', 'native', 'sales',
        'apps/official-quote', ARRAY['app.open'], 'builtin',
        '整理服务范围与明细，预览并导出人民币报价单',
        '录入服务项、数量与单价，核对报价总额和服务条款。草稿保存在当前账号下，可以重新打开或下载报价单。',
        'DEOS', 'published', 'free',
        ARRAY['服务范围与计价明细', '实时预览人民币合计', '保存草稿和导出报价单'],
        '[{"title":"填写服务方案","detail":"录入服务内容、数量、单价及报价条款"},{"title":"确认报价","detail":"核对预览中的明细和总额，保存或下载报价单"}]'::jsonb,
        ARRAY['当前账号的报价草稿']
    ),
    (
        'official-collaboration', '人机协作室', '1.0.0', 'native', 'operations',
        'apps/official-collaboration', ARRAY['app.open'], 'builtin',
        '在任务房间讨论并共享文件与数字员工产物',
        '创建任务房间，邀请同组织成员参与讨论，分享已有权限的工作区文件和数字员工简报。房间成员可查阅共享副本。',
        'DEOS', 'published', 'free',
        ARRAY['按任务创建协作房间', '邀请同组织成员', '共享文件与带来源的简报'],
        '[{"title":"创建房间","detail":"按任务命名并邀请同组织成员"},{"title":"协作交接","detail":"讨论任务，分享获授权的文件和简报"}]'::jsonb,
        ARRAY['已加入房间的消息与产物', '主动分享的工作区文件副本']
    )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app_versions (app_id, version, changelog)
VALUES
    ('official-presentation', '1.0.0', '首个版本：材料生成、演示文稿编辑和 PPTX 导出。'),
    ('official-quote', '1.0.0', '首个版本：服务项计价、报价预览和文件导出。'),
    ('official-collaboration', '1.0.0', '首个版本：任务房间、授权讨论和文件分享。')
ON CONFLICT (app_id, version) DO NOTHING;
