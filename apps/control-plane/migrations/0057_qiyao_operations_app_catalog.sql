INSERT INTO apps (
    id, name, version, type, category, entry, permissions, distribution,
    tagline, summary, publisher, status, plan, highlights, steps, data_access
)
VALUES
    (
        'official-order-tracker', '订单追踪助手', '1.0.0', 'native', 'operations',
        'apps/official-order-tracker', ARRAY['app.open'], 'builtin',
        '核对订单与物流轨迹，记录异常跟进',
        '导入订单和物流轨迹 CSV，按核查日期查看逾期、异常与轨迹停滞。可指定跟进人、保存处理记录并导出清单。',
        'DEOS', 'published', 'free',
        ARRAY['导入订单及物流轨迹表', '查找逾期及停滞订单', '保存和导出跟进记录'],
        '[{"title":"导入物流资料","detail":"导入订单表、轨迹表并选择核查日期"},{"title":"跟进异常","detail":"从异常订单查看物流明细，记录跟进人和处理进度"}]'::jsonb,
        ARRAY['当前账号导入的订单、物流轨迹及跟进记录']
    ),
    (
        'official-finance', '财务 AI 数字员工', '1.0.0', 'native', 'ai',
        'apps/official-finance', ARRAY['app.open'], 'builtin',
        '核对应收与实收，追查分笔金额和差异',
        '导入应收账单及回款 CSV，按订单以人民币分汇总分笔收款与冲销。逐项复核差异，保存人工处理记录并导出报告。',
        'DEOS', 'published', 'free',
        ARRAY['按分核对账款与冲销', '追查回款原始明细', '保存并导出差异复核结果'],
        '[{"title":"导入两份账单","detail":"按表头导入应收订单与回款流水"},{"title":"复核差异","detail":"核对每笔回款和原文件行，记录处理结果"}]'::jsonb,
        ARRAY['当前账号导入的应收账单、回款流水及人工复核记录']
    ),
    (
        'official-data-analysis', '企业数据分析数字员工', '1.0.0', 'native', 'ai',
        'apps/official-data-analysis', ARRAY['app.open'], 'builtin',
        '定义经营指标，从分组异常追溯来源明细',
        '导入 CSV，设置分组字段、指标和异常阈值，查看求和、平均值或行数。可下钻原文件行，保存分析并导出复核记录。',
        'DEOS', 'published', 'free',
        ARRAY['自选指标及分组字段', '用阈值查找异常', '下钻并核查原始数据行'],
        '[{"title":"定义指标","detail":"导入数据表并选择计算方式、分组字段和阈值"},{"title":"复核分组","detail":"查看异常及未参与计算的原始行，保存说明"}]'::jsonb,
        ARRAY['当前账号导入的数据表、指标设置和分析说明']
    )
ON CONFLICT (id) DO NOTHING;

INSERT INTO app_versions (app_id, version, changelog)
VALUES
    ('official-order-tracker', '1.0.0', '首个版本：订单轨迹核查、异常跟进和 CSV 导出。'),
    ('official-finance', '1.0.0', '首个版本：分笔回款核对、差异复核和 CSV 报告。'),
    ('official-data-analysis', '1.0.0', '首个版本：分组指标、异常追溯和经营分析导出。')
ON CONFLICT (app_id, version) DO NOTHING;
