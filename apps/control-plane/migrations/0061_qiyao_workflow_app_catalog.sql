INSERT INTO apps (
    id, name, version, type, category, entry, permissions, distribution,
    tagline, summary, publisher, status, plan, highlights, steps, data_access
)
VALUES
    (
        'official-meeting', 'AI 会议纪要', '1.0.0', 'native', 'content',
        'apps/official-meeting', ARRAY['app.open'], 'builtin',
        '从文字稿或已授权的 WAV 整理会议成果',
        '导入文字稿，或提交 WAV 给已启用的官方转写模型。复核发言人、议题、决定与行动项后，保存并导出纪要。',
        'DEOS', 'published', 'free',
        ARRAY['选择文字稿或 WAV', '确认原文与责任人后导出'],
        '[{"title":"选择文字稿或 WAV","detail":"选择文字稿或 WAV"},{"title":"确认原文与责任人后导出","detail":"确认原文与责任人后导出"}]'::jsonb,
        ARRAY['当前账号的会议原文和主动提交给所选转写模型的 WAV']
    ),
    (
        'official-expenses', '发票报销工具', '1.0.0', 'native', 'operations',
        'apps/official-expenses', ARRAY['app.open'], 'builtin',
        '核对票据、审批记录和报销状态',
        '录入或导入发票，识别重复票据，组建报销单并保留本地审批和付款登记。可导出可追溯的清单。',
        'DEOS', 'published', 'free',
        ARRAY['录入票据并核对重复项', '登记审批和报销进度'],
        '[{"title":"录入票据并核对重复项","detail":"录入票据并核对重复项"},{"title":"登记审批和报销进度","detail":"登记审批和报销进度"}]'::jsonb,
        ARRAY['当前账号保存的票据信息和审批记录']
    ),
    (
        'official-multidimensional-table', 'AI 多维表格', '1.0.0', 'native', 'operations',
        'apps/official-multidimensional-table', ARRAY['app.open'], 'builtin',
        '给经营记录建字段、视图和计算',
        '建立有类型的字段及表格记录，配置筛选与不同视图，计算公式结果并保存表格。',
        'DEOS', 'published', 'free',
        ARRAY['录入记录和字段', '切换视图并核对公式结果'],
        '[{"title":"录入记录和字段","detail":"录入记录和字段"},{"title":"切换视图并核对公式结果","detail":"切换视图并核对公式结果"}]'::jsonb,
        ARRAY['当前账号的表格字段、记录、公式和视图']
    ),
    (
        'official-sleep', '睡眠监测器', '1.0.0', 'native', '生活与休闲',
        'apps/official-sleep', ARRAY['app.open'], 'builtin',
        '查看可追溯的睡眠记录与趋势',
        '导入记录或运行本地模拟数据，查看睡眠时长、时间趋势及不同数据来源。',
        'DEOS', 'published', 'free',
        ARRAY['导入设备数据或选择模拟样例', '核对连续日期的趋势和来源'],
        '[{"title":"导入设备数据或选择模拟样例","detail":"导入设备数据或选择模拟样例"},{"title":"核对连续日期的趋势和来源","detail":"核对连续日期的趋势和来源"}]'::jsonb,
        ARRAY['当前账号的导入记录和模拟记录']
    ),
    (
        'official-gesture-tree', '手势交互圣诞树', '1.0.0', 'native', '生活与休闲',
        'apps/official-gesture-tree', ARRAY['app.open'], 'builtin',
        '用手势或键盘装饰圣诞树',
        '在本机交互中放置、移动和调整装饰。支持键盘操作和本机手势识别，可保存布局。',
        'DEOS', 'published', 'free',
        ARRAY['选择装饰和交互方式', '调整布局并保存'],
        '[{"title":"选择装饰和交互方式","detail":"选择装饰和交互方式"},{"title":"调整布局并保存","detail":"调整布局并保存"}]'::jsonb,
        ARRAY['本机手势交互及当前账号保存的装饰布局']
    ),
    (
        'official-expert-distill', '专家经验蒸馏器', '1.0.0', 'native', 'ai',
        'apps/official-expert-distill', ARRAY['app.open'], 'builtin',
        '从访谈中追问依据、边界和例外',
        '录入访谈原文，逐句标记依据与例外，记录追问及回答。将经验编成带原文依据的操作手册。',
        'DEOS', 'published', 'free',
        ARRAY['录入专家访谈并标记原句', '整理经验和例外并导出'],
        '[{"title":"录入专家访谈并标记原句","detail":"录入专家访谈并标记原句"},{"title":"整理经验和例外并导出","detail":"整理经验和例外并导出"}]'::jsonb,
        ARRAY['当前账号录入的访谈、追问和经验手册']
    ),
    (
        'official-customer-profile', '客户画像分析器', '1.0.0', 'native', 'sales',
        'apps/official-customer-profile', ARRAY['app.open'], 'builtin',
        '让客户需求和购买信号有原文依据',
        '录入样本，标注需求、信号与待确认项。保留原文引用并核对相互矛盾的陈述后导出画像。',
        'DEOS', 'published', 'free',
        ARRAY['录入样本并标记客户原话', '筛选画像要点并导出'],
        '[{"title":"录入样本并标记客户原话","detail":"录入样本并标记客户原话"},{"title":"筛选画像要点并导出","detail":"筛选画像要点并导出"}]'::jsonb,
        ARRAY['当前账号录入的客户样本和人工标记']
    ),
    (
        'official-poster', 'AI 海报设计', '1.0.0', 'native', 'content',
        'apps/official-poster', ARRAY['app.open'], 'builtin',
        '用政企模板排版并导出成品',
        '按活动海报、品牌宣传、产品介绍和社交媒体场景排版。可导入本地图片，调整样式并下载 PNG。',
        'DEOS', 'published', 'free',
        ARRAY['选择场景并录入海报内容', '预览调整并保存 PNG'],
        '[{"title":"选择场景并录入海报内容","detail":"选择场景并录入海报内容"},{"title":"预览调整并保存 PNG","detail":"预览调整并保存 PNG"}]'::jsonb,
        ARRAY['当前账号录入的海报文字、排版及所选图片']
    ),
    (
        'official-music', 'AI 音乐生成', '1.0.0', 'native', 'content',
        'apps/official-music', ARRAY['app.open'], 'builtin',
        '为不同用途生成并试听本地音轨',
        '按用途、速度和配置生成可比较的合成音乐。可以试听、保存版本，并导出可播放 WAV。',
        'DEOS', 'published', 'free',
        ARRAY['选择用途、速度和乐器', '试听比较并导出音轨'],
        '[{"title":"选择用途、速度和乐器","detail":"选择用途、速度和乐器"},{"title":"试听比较并导出音轨","detail":"试听比较并导出音轨"}]'::jsonb,
        ARRAY['当前账号保存的合成配置和音乐版本']
    ),
    (
        'official-ad-operations', '电商投流数字员工', '1.0.0', 'native', 'sales',
        'apps/official-ad-operations', ARRAY['app.open'], 'builtin',
        '复核广告花费、成交和调参结果',
        '导入计划及素材明细，对照花费与成交，识别异常，试算预算并生成可交给人工的复核待办和报告。',
        'DEOS', 'published', 'free',
        ARRAY['录入两期投放明细', '复核异常并试算调整'],
        '[{"title":"录入两期投放明细","detail":"录入两期投放明细"},{"title":"复核异常并试算调整","detail":"复核异常并试算调整"}]'::jsonb,
        ARRAY['当前账号的投放明细、试算和待办']
    ),
    (
        'official-match-three', '豌豆消消乐', '1.0.0', 'native', '生活与休闲',
        'apps/official-match-three', ARRAY['app.open'], 'builtin',
        '在原创豌豆棋盘里完成消除挑战',
        '交换相邻图形，形成三连或更长组合并完成关卡目标。支持查看分数、暂停、重开与保存进度。',
        'DEOS', 'published', 'free',
        ARRAY['从原创关卡开始消除', '完成目标或保存当前局'],
        '[{"title":"从原创关卡开始消除","detail":"从原创关卡开始消除"},{"title":"完成目标或保存当前局","detail":"完成目标或保存当前局"}]'::jsonb,
        ARRAY['当前账号保存的关卡、分数和进度']
    )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app_versions (app_id, version, changelog)
VALUES
    ('official-meeting', '1.0.0', '首个版本：选择文字稿或 WAV，确认原文与责任人后导出。'),
    ('official-expenses', '1.0.0', '首个版本：录入票据并核对重复项，登记审批和报销进度。'),
    ('official-multidimensional-table', '1.0.0', '首个版本：录入记录和字段，切换视图并核对公式结果。'),
    ('official-sleep', '1.0.0', '首个版本：导入设备数据或选择模拟样例，核对连续日期的趋势和来源。'),
    ('official-gesture-tree', '1.0.0', '首个版本：选择装饰和交互方式，调整布局并保存。'),
    ('official-expert-distill', '1.0.0', '首个版本：录入专家访谈并标记原句，整理经验和例外并导出。'),
    ('official-customer-profile', '1.0.0', '首个版本：录入样本并标记客户原话，筛选画像要点并导出。'),
    ('official-poster', '1.0.0', '首个版本：选择场景并录入海报内容，预览调整并保存 PNG。'),
    ('official-music', '1.0.0', '首个版本：选择用途、速度和乐器，试听比较并导出音轨。'),
    ('official-ad-operations', '1.0.0', '首个版本：录入两期投放明细，复核异常并试算调整。'),
    ('official-match-three', '1.0.0', '首个版本：从原创关卡开始消除，完成目标或保存当前局。')
ON CONFLICT (app_id, version) DO NOTHING;
