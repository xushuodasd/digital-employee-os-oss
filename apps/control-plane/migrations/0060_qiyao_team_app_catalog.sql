INSERT INTO apps (
    id, name, version, type, category, entry, permissions, distribution,
    tagline, summary, publisher, status, plan, highlights, steps, data_access
)
VALUES
    (
        'official-survey', 'AI 问卷', '1.0.0', 'native', 'operations',
        'apps/official-survey', ARRAY['app.open'], 'builtin',
        '设计问卷并分析实际填写',
        '编辑多种题型和必填项，试填并查看答案分布，导出同一份问卷的 CSV。示例和新收集的答卷各有明确入口。',
        'DEOS', 'published', 'free',
        ARRAY['编辑题目', '汇总并导出答案'],
        '[{"title":"编辑题目","detail":"编辑题目"},{"title":"汇总并导出答案","detail":"汇总并导出答案"}]'::jsonb,
        ARRAY['当前账号保存的问卷和答卷']
    ),
    (
        'official-tender', '招标助手', '1.0.0', 'native', 'operations',
        'apps/official-tender', ARRAY['app.open'], 'builtin',
        '从招标条款生成带出处的响应清单',
        '导入可读的招标材料，标出资格条件及评分项。在复核工作台补充材料和负责人，导出原文出处与响应清单。',
        'DEOS', 'published', 'free',
        ARRAY['录入招标原文并定位条款', '复核响应人与证据'],
        '[{"title":"录入招标原文并定位条款","detail":"录入招标原文并定位条款"},{"title":"复核响应人与证据","detail":"复核响应人与证据"}]'::jsonb,
        ARRAY['当前账号录入的招标文本及响应清单']
    ),
    (
        'official-content', '内容员工', '1.0.0', 'native', 'content',
        'apps/official-content', ARRAY['app.open'], 'builtin',
        '整理品牌资料，交付分渠道稿件',
        '根据品牌简报整理不同渠道的草稿，编辑正文、配图和替代文本。保存版本并导出可读的成品。',
        'DEOS', 'published', 'free',
        ARRAY['整理品牌简报和约束', '改稿、核对配图并导出'],
        '[{"title":"整理品牌简报和约束","detail":"整理品牌简报和约束"},{"title":"改稿、核对配图并导出","detail":"改稿、核对配图并导出"}]'::jsonb,
        ARRAY['当前账号录入的品牌资料、图片及稿件']
    ),
    (
        'official-customer-success', '增值服务员工', '1.0.0', 'native', 'sales',
        'apps/official-customer-success', ARRAY['app.open'], 'builtin',
        '核对服务办理条件和后续步骤',
        '根据已录入的服务范围和办理条件复核案例，解释适用项和证据不足之处，保存跟进建议。',
        'DEOS', 'published', 'free',
        ARRAY['录入服务条件和案例事实', '核对办理建议并记录跟进'],
        '[{"title":"录入服务条件和案例事实","detail":"录入服务条件和案例事实"},{"title":"核对办理建议并记录跟进","detail":"核对办理建议并记录跟进"}]'::jsonb,
        ARRAY['当前账号录入的服务政策和客户案例']
    ),
    (
        'official-support', '客服员工', '1.0.0', 'native', 'operations',
        'apps/official-support', ARRAY['app.open'], 'builtin',
        '用政策原文和订单证据处理工单',
        '整理工单、订单与制度条款。引用可核对的政策原文，编辑答复或记录人工交接，保留工单全程。',
        'DEOS', 'published', 'free',
        ARRAY['录入工单和可核对政策', '复核答复或记录人工交接'],
        '[{"title":"录入工单和可核对政策","detail":"录入工单和可核对政策"},{"title":"复核答复或记录人工交接","detail":"复核答复或记录人工交接"}]'::jsonb,
        ARRAY['当前账号录入的工单、订单及引用材料']
    ),
    (
        'official-kanban', '项目任务看板', '1.0.0', 'native', 'operations',
        'apps/official-kanban', ARRAY['app.open'], 'builtin',
        '分配任务，查看逾期和被阻塞事项',
        '创建并分派任务，设置截止日期与前置依赖。根据执行进度调整看板，查看需要协调的工作。',
        'DEOS', 'published', 'free',
        ARRAY['建立任务并设置依赖', '调整状态和查看阻塞'],
        '[{"title":"建立任务并设置依赖","detail":"建立任务并设置依赖"},{"title":"调整状态和查看阻塞","detail":"调整状态和查看阻塞"}]'::jsonb,
        ARRAY['当前账号保存的任务、负责人和依赖']
    ),
    (
        'official-geo', 'GEO 员工', '1.0.0', 'native', 'content',
        'apps/official-geo', ARRAY['app.open'], 'builtin',
        '把页面诊断与优化建议追溯到原文',
        '对照购买问题、产品资料和页面内容，标出证据缺口、冲突与现有来源。复核后导出优化清单。',
        'DEOS', 'published', 'free',
        ARRAY['录入购买问题和页面原文', '核对证据缺口及优化事项'],
        '[{"title":"录入购买问题和页面原文","detail":"录入购买问题和页面原文"},{"title":"核对证据缺口及优化事项","detail":"核对证据缺口及优化事项"}]'::jsonb,
        ARRAY['当前账号录入的产品与页面材料']
    ),
    (
        'official-hr', '人事管理系统', '1.0.0', 'native', 'operations',
        'apps/official-hr', ARRAY['app.open'], 'builtin',
        '维护人事档案和本地行政流程',
        '维护员工、工位、考勤、工卡、职位与候选人。记录并复核行政和差旅请求，可导出筛选结果。',
        'DEOS', 'published', 'free',
        ARRAY['录入人事、招聘及行政记录', '复核假勤、工卡或行程并导出'],
        '[{"title":"录入人事、招聘及行政记录","detail":"录入人事、招聘及行政记录"},{"title":"复核假勤、工卡或行程并导出","detail":"复核假勤、工卡或行程并导出"}]'::jsonb,
        ARRAY['当前账号录入的人事及行政信息']
    ),
    (
        'official-whiteboard', '共享白板', '1.0.0', 'native', 'operations',
        'apps/official-whiteboard', ARRAY['app.open'], 'builtin',
        '在任务房间共同整理便签和关系图',
        '受邀房间成员可绘画、移动便签和节点、添加连线，保存共享版本或下载 SVG。多人同时编辑时显示版本冲突。',
        'DEOS', 'published', 'free',
        ARRAY['打开已经加入的任务房间', '编辑、同步并导出白板'],
        '[{"title":"打开已经加入的任务房间","detail":"打开已经加入的任务房间"},{"title":"编辑、同步并导出白板","detail":"编辑、同步并导出白板"}]'::jsonb,
        ARRAY['获授权房间内的共享白板及版本']
    ),
    (
        'official-screen-recorder', '画板录屏', '1.0.0', 'native', 'content',
        'apps/official-screen-recorder', ARRAY['app.open'], 'builtin',
        '录制经许可的窗口、页面或屏幕',
        '在浏览器中选择共享来源，暂停或继续录制。结束后本地预览并下载影音文件。',
        'DEOS', 'published', 'free',
        ARRAY['选择允许共享的来源', '录制、回放与下载'],
        '[{"title":"选择允许共享的来源","detail":"选择允许共享的来源"},{"title":"录制、回放与下载","detail":"录制、回放与下载"}]'::jsonb,
        ARRAY['浏览器在用户许可后采集的屏幕和所选音轨']
    ),
    (
        'official-video-generation', 'AI 视频生成', '1.0.0', 'native', 'content',
        'apps/official-video-generation', ARRAY['app.open'], 'builtin',
        '从分镜和素材合成短片或生成镜头',
        '导入和裁切素材，在分镜中调整画面及字幕。可通过官方模型生成新镜头，并预览或下载可播放的视频。',
        'DEOS', 'published', 'free',
        ARRAY['整理分镜及本地素材', '预览成片或生成新镜头'],
        '[{"title":"整理分镜及本地素材","detail":"整理分镜及本地素材"},{"title":"预览成片或生成新镜头","detail":"预览成片或生成新镜头"}]'::jsonb,
        ARRAY['当前账号的分镜、字幕和主动提交给所选模型的提示词或首帧']
    ),
    (
        'official-video-editor', '视频剪辑', '1.0.0', 'native', 'content',
        'apps/official-video-editor', ARRAY['app.open'], 'builtin',
        '组合和裁切片段，导出成片',
        '导入本机视频，调整时间线、裁切范围和片段顺序。在浏览器预览成片、保存项目或导出可播放视频。',
        'DEOS', 'published', 'free',
        ARRAY['导入素材并调整时间线', '预览并导出视频'],
        '[{"title":"导入素材并调整时间线","detail":"导入素材并调整时间线"},{"title":"预览并导出视频","detail":"预览并导出视频"}]'::jsonb,
        ARRAY['用户选择的本机媒体及当前账号保存的项目时间线']
    )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app_versions (app_id, version, changelog)
VALUES
    ('official-survey', '1.0.0', '首个版本：编辑题目，汇总并导出答案。'),
    ('official-tender', '1.0.0', '首个版本：录入招标原文并定位条款，复核响应人与证据。'),
    ('official-content', '1.0.0', '首个版本：整理品牌简报和约束，改稿、核对配图并导出。'),
    ('official-customer-success', '1.0.0', '首个版本：录入服务条件和案例事实，核对办理建议并记录跟进。'),
    ('official-support', '1.0.0', '首个版本：录入工单和可核对政策，复核答复或记录人工交接。'),
    ('official-kanban', '1.0.0', '首个版本：建立任务并设置依赖，调整状态和查看阻塞。'),
    ('official-geo', '1.0.0', '首个版本：录入购买问题和页面原文，核对证据缺口及优化事项。'),
    ('official-hr', '1.0.0', '首个版本：录入人事、招聘及行政记录，复核假勤、工卡或行程并导出。'),
    ('official-whiteboard', '1.0.0', '首个版本：打开已经加入的任务房间，编辑、同步并导出白板。'),
    ('official-screen-recorder', '1.0.0', '首个版本：选择允许共享的来源，录制、回放与下载。'),
    ('official-video-generation', '1.0.0', '首个版本：整理分镜及本地素材，预览成片或生成新镜头。'),
    ('official-video-editor', '1.0.0', '首个版本：导入素材并调整时间线，预览并导出视频。')
ON CONFLICT (app_id, version) DO NOTHING;
