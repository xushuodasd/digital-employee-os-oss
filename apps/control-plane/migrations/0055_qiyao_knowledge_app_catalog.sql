INSERT INTO apps (
    id, name, version, type, category, entry, permissions, distribution,
    tagline, summary, publisher, status, plan, highlights, steps, data_access
)
VALUES
    (
        'official-handoff', '工作交接助手', '1.0.0', 'native', 'operations',
        'apps/official-handoff', ARRAY['app.open'], 'builtin',
        '核对多版项目记录，归档决定和待办',
        '按版本核对项目记录，标注原文中的决定与待办，逐项确认后导出带原文出处的交接包。',
        'DEOS', 'published', 'free',
        ARRAY['对照多版记录和原文行号', '确认交接决定与待办', '导出带出处的文本交接包'],
        '[{"title":"录入各版记录","detail":"添加有日期的项目材料并标注有关原文"},{"title":"核对交接包","detail":"确认待移交决定，明确接手人与后续任务"}]'::jsonb,
        ARRAY['当前账号添加的项目记录及交接草稿']
    ),
    (
        'official-enterprise-qa', '企业知识问答助手', '1.0.0', 'native', 'ai',
        'apps/official-enterprise-qa', ARRAY['app.open'], 'builtin',
        '按问题查找制度原文、适用条件和办理路径',
        '录入有权使用的制度文本，按问题检索相关条款。答复可打开原文定位，证据不足或多版说法不同时会提示复核。',
        'DEOS', 'published', 'free',
        ARRAY['检索已录入制度', '定位原文行及适用条件', '提示缺证据和多版本冲突'],
        '[{"title":"录入制度","detail":"添加制度原文并按需标注适用条件和咨询路径"},{"title":"查找依据","detail":"输入事项，打开答复所引条款并复核"}]'::jsonb,
        ARRAY['当前账号录入的制度文本及查询']
    ),
    (
        'official-sop', 'SOP 规范过滤器', '1.0.0', 'native', 'operations',
        'apps/official-sop', ARRAY['app.open'], 'builtin',
        '按同一标准核对多份规范并导出修订清单',
        '录入标准和待核对的材料，比较原文措辞与缺项。查看系统标出的差异和需人工复核的条款，记录并导出修订意见。',
        'DEOS', 'published', 'free',
        ARRAY['同一标准比对多份文本', '标出措辞差异及原文', '记录并导出修订意见'],
        '[{"title":"录入核对项","detail":"添加材料和可在原文定位的标准条款"},{"title":"复核并记录","detail":"核对差异和缺项，下载带出处的修订清单"}]'::jsonb,
        ARRAY['当前账号保存的标准、材料及修订意见']
    )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app_versions (app_id, version, changelog)
VALUES
    ('official-handoff', '1.0.0', '首个版本：记录版本复核、交接待办和文本导出。'),
    ('official-enterprise-qa', '1.0.0', '首个版本：制度条款检索、原文定位和多版本提醒。'),
    ('official-sop', '1.0.0', '首个版本：规范文本核对、原文出处和修订清单。')
ON CONFLICT (app_id, version) DO NOTHING;
