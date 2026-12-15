INSERT INTO apps (
    id, name, version, type, category, entry, permissions, distribution,
    tagline, summary, publisher, status, plan, highlights, steps, data_access
)
VALUES
    (
        'official-campus-food', '北理工园区吃什么', '1.0.0', 'native', '生活与休闲',
        'apps/official-campus-food', ARRAY['app.open'], 'builtin',
        '按园区、餐别、口味和预算选一餐',
        '从本地示例菜单或自己导入的菜单中筛选餐点。可在筛选结果中随机选餐，保存收藏和选餐记录。',
        'DEOS', 'published', 'free',
        ARRAY['导入文本菜单', '按条件筛选并随机选餐', '保存收藏和选餐记录'],
        '[{"title":"选菜单","detail":"试用园区示例菜单，或导入自备菜单"},{"title":"选这一餐","detail":"设置筛选条件，随机选择或收藏餐点"}]'::jsonb,
        ARRAY['当前账号的导入菜单、筛选条件、收藏和选餐记录']
    ),
    (
        'official-milk-tea', '奶茶选择器', '1.0.0', 'native', '生活与休闲',
        'apps/official-milk-tea', ARRAY['app.open'], 'builtin',
        '按预算选饮品，自定义糖度、冰量和加料',
        '使用示例菜单或从浏览器读取自己选择的菜单 API。比较饮品与加料的价格，保存喜欢的配方。',
        'DEOS', 'published', 'free',
        ARRAY['切换菜单来源', '筛选饮品与比较加料价格', '保存个人配方'],
        '[{"title":"选饮品","detail":"使用示例菜单或连接自选菜单 API，按预算筛选"},{"title":"调出配方","detail":"设置糖度、冰量和加料，核对总价并收藏"}]'::jsonb,
        ARRAY['浏览器请求用户指定的菜单 API', '当前账号的菜单与配方']
    ),
    (
        'official-accompaniment', '赛博伴奏器', '1.0.0', 'native', '生活与休闲',
        'apps/official-accompaniment', ARRAY['app.open'], 'builtin',
        '用循环伴奏练习，按需调整速度和调性',
        '选择速度、拍号、主音、调式和节奏，使用浏览器内置音频播放循环伴奏。可保存并重用练习设置。',
        'DEOS', 'published', 'free',
        ARRAY['实时合成循环伴奏', '显示小节拍点与循环和弦', '保存练习设置'],
        '[{"title":"设置伴奏","detail":"选择速度、拍号、主音和节奏"},{"title":"开始练习","detail":"播放循环伴奏，按需停止并保存设置"}]'::jsonb,
        ARRAY['当前账号的伴奏设置', '浏览器合成播放音频']
    )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app_versions (app_id, version, changelog)
VALUES
    ('official-campus-food', '1.0.0', '首个版本：菜单导入、餐点筛选和选餐记录。'),
    ('official-milk-tea', '1.0.0', '首个版本：菜单来源切换、饮品筛选和配方收藏。'),
    ('official-accompaniment', '1.0.0', '首个版本：循环伴奏、拍点显示和伴奏设置保存。')
ON CONFLICT (app_id, version) DO NOTHING;
