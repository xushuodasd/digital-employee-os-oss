INSERT INTO apps (
    id, name, version, type, category, entry, permissions, distribution,
    tagline, summary, publisher, status, plan, highlights, steps, data_access
)
VALUES (
    'official-policy-intelligence', '政策、情报员工', '1.0.0', 'native', 'ai',
    'apps/official-policy-intelligence', ARRAY['app.open'], 'builtin',
    '订阅政策主题，查阅每日简报与原文出处',
    '按主题、时间和时区安排政策简报。从个人工作区查阅运行结果和原文链接。',
    'DEOS', 'published', 'free',
    ARRAY['每日定时执行', '查看运行记录和简报原文出处'],
    '[{"title":"设定计划","detail":"填写主题、时间和时区"},{"title":"阅读简报","detail":"从运行记录打开结果和原文链接"}]'::jsonb,
    ARRAY['个人简报计划', '个人工作区的运行记录与简报文件']
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO app_versions (app_id, version, changelog)
VALUES ('official-policy-intelligence', '1.0.0', '首个版本：简报订阅、运行记录和产物阅读。')
ON CONFLICT (app_id, version) DO NOTHING;
