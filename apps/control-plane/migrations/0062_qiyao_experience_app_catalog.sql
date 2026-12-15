INSERT INTO apps (
    id, name, version, type, category, entry, permissions, distribution,
    tagline, summary, publisher, status, plan, highlights, steps, data_access
)
VALUES
    (
        'official-product-3d', '3D 产品动画', '1.0.0', 'native', 'content',
        'apps/official-product-3d', ARRAY['app.open'], 'builtin',
        '用三维模型展示拆解、镜头和装配过程',
        '载入原创样例或 OBJ 模型，用三维舞台调整分组爆炸程度、镜头和关键帧，并保存、导出静帧或动画。',
        'DEOS', 'published', 'free',
        ARRAY['载入模型并检查零件分组', '调整镜头和关键帧后预览导出'],
        '[{"title":"载入模型并检查零件分组","detail":"载入模型并检查零件分组"},{"title":"调整镜头和关键帧后预览导出","detail":"调整镜头和关键帧后预览导出"}]'::jsonb,
        ARRAY['用户选取的 OBJ 模型及保存的三维场景']
    ),
    (
        'official-research-writing', '一站式论文写作平台', '1.0.0', 'native', 'content',
        'apps/official-research-writing', ARRAY['app.open'], 'builtin',
        '从大纲和引文写到可导出的论文',
        '维护题目、摘要、正文、引文和参考文献。保留修订快照，核对引用并导出论文 HTML。',
        'DEOS', 'published', 'free',
        ARRAY['搭建提纲并录入真实来源', '核对引用和修订后导出'],
        '[{"title":"搭建提纲并录入真实来源","detail":"搭建提纲并录入真实来源"},{"title":"核对引用和修订后导出","detail":"核对引用和修订后导出"}]'::jsonb,
        ARRAY['当前账号录入的论文草稿、文献及版本']
    ),
    (
        'official-three-kingdoms', '重生之我在三国当皇帝', '1.0.0', 'native', '生活与休闲',
        'apps/official-three-kingdoms', ARRAY['app.open'], 'builtin',
        '选择角色并经营原创三国故事',
        '从角色和初始资源出发，应对原创事件、经营州郡、提升属性。选择造成可追溯的后果，进度可恢复。',
        'DEOS', 'published', 'free',
        ARRAY['选择角色并开启故事', '作出选择并查看后续局势'],
        '[{"title":"选择角色并开启故事","detail":"选择角色并开启故事"},{"title":"作出选择并查看后续局势","detail":"作出选择并查看后续局势"}]'::jsonb,
        ARRAY['当前账号的角色、剧情选择与进度']
    ),
    (
        'official-tower-rpg', '魔塔题材游戏', '1.0.0', 'native', '生活与休闲',
        'apps/official-tower-rpg', ARRAY['app.open'], 'builtin',
        '在原创楼层挑战敌人和资源管理',
        '探索原创爬塔楼层，管理生命、道具和钥匙，挑战或避开敌人。进度可保存并重新开始。',
        'DEOS', 'published', 'free',
        ARRAY['开始原创关卡并学习键盘操作', '探索楼层、使用资源并保存'],
        '[{"title":"开始原创关卡并学习键盘操作","detail":"开始原创关卡并学习键盘操作"},{"title":"探索楼层、使用资源并保存","detail":"探索楼层、使用资源并保存"}]'::jsonb,
        ARRAY['当前账号的楼层、资源和挑战记录']
    ),
    (
        'official-spoken-english', '天天口语', '1.0.0', 'native', '生活与休闲',
        'apps/official-spoken-english', ARRAY['app.open'], 'builtin',
        '围绕主题练习并回听英语口语',
        '选择练习主题，在浏览器授权后录音并回听。记录自评、口述文字和观察，保存练习历史。',
        'DEOS', 'published', 'free',
        ARRAY['选主题并在本机录音', '回听后完成自评并记录'],
        '[{"title":"选主题并在本机录音","detail":"选主题并在本机录音"},{"title":"回听后完成自评并记录","detail":"回听后完成自评并记录"}]'::jsonb,
        ARRAY['本机录音和当前账号选择保存的口语文字与自评']
    ),
    (
        'official-desktop-pet', '桌宠模拟器', '1.0.0', 'native', '生活与休闲',
        'apps/official-desktop-pet', ARRAY['app.open'], 'builtin',
        '用本地图片养一只可互动的桌宠',
        '从本机图片生成二维或三维立牌预览。编辑表情、动作和提示，开启可拖动桌宠并保存配置。',
        'DEOS', 'published', 'free',
        ARRAY['导入图片并设置效果', '开启悬浮桌宠并保存配置'],
        '[{"title":"导入图片并设置效果","detail":"导入图片并设置效果"},{"title":"开启悬浮桌宠并保存配置","detail":"开启悬浮桌宠并保存配置"}]'::jsonb,
        ARRAY['当前账号选择的宠物图片与配置']
    )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app_versions (app_id, version, changelog)
VALUES
    ('official-product-3d', '1.0.0', '首个版本：载入模型并检查零件分组，调整镜头和关键帧后预览导出。'),
    ('official-research-writing', '1.0.0', '首个版本：搭建提纲并录入真实来源，核对引用和修订后导出。'),
    ('official-three-kingdoms', '1.0.0', '首个版本：选择角色并开启故事，作出选择并查看后续局势。'),
    ('official-tower-rpg', '1.0.0', '首个版本：开始原创关卡并学习键盘操作，探索楼层、使用资源并保存。'),
    ('official-spoken-english', '1.0.0', '首个版本：选主题并在本机录音，回听后完成自评并记录。'),
    ('official-desktop-pet', '1.0.0', '首个版本：导入图片并设置效果，开启悬浮桌宠并保存配置。')
ON CONFLICT (app_id, version) DO NOTHING;
