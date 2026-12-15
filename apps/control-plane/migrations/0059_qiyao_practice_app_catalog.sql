INSERT INTO apps (
    id, name, version, type, category, entry, permissions, distribution,
    tagline, summary, publisher, status, plan, highlights, steps, data_access
)
VALUES
    (
        'official-employee-training', '数字员工训练场', '1.0.0', 'native', 'ai',
        'apps/official-employee-training', ARRAY['app.open'], 'builtin',
        '对照任务输出和工具事实复核数字员工',
        '定义任务输入、期望工具调用与输出，使用本地夹具回放。逐步核对差异，保存并导出复核记录。',
        'DEOS', 'published', 'free',
        ARRAY['设置任务及期望', '回放本地夹具', '逐步核对并导出'],
        '[{"title":"设定预期","detail":"填写任务和每步期望，也可载入示例"},{"title":"回放复核","detail":"比对工具参数与输出，保存或导出记录"}]'::jsonb,
        ARRAY['当前账号录入的场景、夹具和复核记录']
    ),
    (
        'official-diagram', '架构流程图生成器', '1.0.0', 'native', 'operations',
        'apps/official-diagram', ARRAY['app.open'], 'builtin',
        '把流程描述变成可编辑的节点和连线',
        '输入流程描述生成架构图。支持手动增删节点和连线、拖动或用键盘移动节点，并保存和导出 SVG。',
        'DEOS', 'published', 'free',
        ARRAY['从描述生成流程图', '编辑节点和连线', '下载独立 SVG'],
        '[{"title":"描述流程","detail":"按节点间关系输入流程描述"},{"title":"编辑和导出","detail":"拖动或用方向键调整节点，保存并下载 SVG"}]'::jsonb,
        ARRAY['当前账号录入的流程描述和保存的图稿']
    ),
    (
        'official-campaign', '投放员工', '1.0.0', 'native', 'sales',
        'apps/official-campaign', ARRAY['app.open'], 'builtin',
        '管理邀约线索、分发稿和交接待办',
        '汇总活动线索和联系同意，记录邀约与交接进度。编辑分发稿并导出文件，发送与实际分发由用户自行完成。',
        'DEOS', 'published', 'free',
        ARRAY['管理有来源的活动线索', '追踪邀约与后续任务', '导出分发稿和跟进计划'],
        '[{"title":"登记活动与线索","detail":"填写活动、联系人、来源和负责人"},{"title":"推进并交接","detail":"记录邀约进度，导出分发稿和待跟进任务"}]'::jsonb,
        ARRAY['当前账号录入的联系人、活动及分发稿']
    ),
    (
        'official-government-writing', 'AI 公文协作助手', '1.0.0', 'native', 'content',
        'apps/official-government-writing', ARRAY['app.open'], 'builtin',
        '从材料起草公文，留存核稿与修订',
        '按通知、请示等文种组织材料，编辑正文和落款。记录核稿意见和修订版本，导出可打印的清稿。',
        'DEOS', 'published', 'free',
        ARRAY['按常用文种拟稿', '保留核稿意见与版本', '导出可打印 HTML 清稿'],
        '[{"title":"准备材料","detail":"选择文种，填入责任单位、正文材料和日期"},{"title":"核稿并定稿","detail":"修订正文、保存版本并导出清稿"}]'::jsonb,
        ARRAY['当前账号录入的公文材料、正文及核稿记录']
    ),
    (
        'official-contract-review', '法务与合同审阅助手', '1.0.0', 'native', 'operations',
        'apps/official-contract-review', ARRAY['app.open'], 'builtin',
        '对照两版合同及原文，记录复审事项',
        '并排比较原版和修改版合同，查找被修改、删除或增加的条款及原文行。由审阅人标注风险和处理动作并导出清单。',
        'DEOS', 'published', 'free',
        ARRAY['对照条款文字及原文行', '记录风险和处理进度', '导出带原文的审阅清单'],
        '[{"title":"导入两个版本","detail":"粘贴或导入双方有权处理的合同正文"},{"title":"记录复审","detail":"定位原文差异，填写处理状态与复审意见"}]'::jsonb,
        ARRAY['当前账号录入的两版合同正文和人工审阅记录']
    )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app_versions (app_id, version, changelog)
VALUES
    ('official-employee-training', '1.0.0', '首个版本：本地任务回放、调用比较和复核导出。'),
    ('official-diagram', '1.0.0', '首个版本：描述成图、节点编辑和 SVG 导出。'),
    ('official-campaign', '1.0.0', '首个版本：活动线索、邀约记录和分发稿。'),
    ('official-government-writing', '1.0.0', '首个版本：公文起草、核稿、留版与清稿导出。'),
    ('official-contract-review', '1.0.0', '首个版本：合同条款比较、原文定位及审阅导出。')
ON CONFLICT (app_id, version) DO NOTHING;
