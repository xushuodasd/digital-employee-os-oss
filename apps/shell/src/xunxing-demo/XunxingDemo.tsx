import { useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  Clipboard,
  Download,
  FileChartColumn,
  FileText,
  FileUp,
  Layers,
  Monitor,
  Newspaper,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { downloadCsv, readCsvFile } from '../official-apps/tabular-import/csv';
import { saveBlobDownload } from '../shell/documentPreview';
import { attendancePng, reportLimit } from './attendanceReport';
import { useDesktopStore } from '../shell/desktopStore';
import { EnrollmentPreview } from './EnrollmentPreview';
import {
  analysisPrompt,
  analyze,
  appPrompt,
  briefExample,
  comparisonLabel,
  rate,
  sampleCsv,
  sampleRows,
  summary,
} from './scenarios';
import './xunxing-demo.css';

const scenes = [
  {
    id: 'brief',
    label: '智能简报',
    icon: Newspaper,
    title: 'AI 实践活动周报',
    hint: '公告快照与预设筛选结果 · 可试加主办方更正',
  },
  {
    id: 'data',
    label: '数据分析',
    icon: FileChartColumn,
    title: '活动到场复盘',
    hint: '在本机计算，选择的文件及结果不会带入巡星。',
  },
  {
    id: 'app',
    label: '应用生成',
    icon: Layers,
    title: '从一句需求到报名册',
    hint: '内置示例预览，未发布。关闭窗口或重置后清空记录。',
  },
] as const;

export default function XunxingDemo() {
  const [scene, setScene] = useState<(typeof scenes)[number]>(scenes[0]);
  const [updated, setUpdated] = useState(false);
  const [openedApp, setOpenedApp] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const brief = briefExample(updated);
  const toAgent = () => {
    const text =
      scene.id === 'app' ? appPrompt : scene.id === 'brief' ? brief.prompt : analysisPrompt;
    useDesktopStore.setState({
      xunxingBuildRequested: false,
      xunxingExample: { text, build: scene.id === 'app' },
    });
    useDesktopStore.getState().openApp('system-xunxing');
  };
  return (
    <section className="xd" aria-label="巡星演示">
      <div className="xd-top">
        <div className="xd-tabs" role="group" aria-label="演示场景">
          {scenes.map((s) => (
            <button
              key={s.id}
              aria-pressed={s.id === scene.id}
              onClick={() => {
                setScene(s);
                if (s.id === 'app') setOpenedApp(true);
                if (scroll.current) scroll.current.scrollTop = 0;
              }}
            >
              <s.icon size={17} />
              {s.label}
            </button>
          ))}
        </div>
        <span>
          <Monitor size={15} />
          本地演示 · 未调用模型
        </span>
      </div>
      <div className="xd-scroll" ref={scroll}>
        <div className="xd-inner">
          <header className="xd-heading">
            <div>
              <h2>{scene.title}</h2>
              <p>{scene.hint}</p>
            </div>
            <div className="xd-handoff">
              <button className="xd-button xd-primary" onClick={toAgent}>
                带到巡星
                <ArrowUpRight size={16} />
              </button>
              <small>只填入内置示例，发送可能计费</small>
            </div>
          </header>
          {scene.id === 'brief' && (
            <Brief
              key={String(updated)}
              brief={brief}
              updated={updated}
              toggle={() => setUpdated(!updated)}
            />
          )}
          <div hidden={scene.id !== 'data'}>
            <Analysis />
          </div>
          <div hidden={scene.id !== 'app'}>{openedApp && <EnrollmentPreview />}</div>
        </div>
      </div>
    </section>
  );
}

function Brief({
  brief,
  updated,
  toggle,
}: {
  brief: ReturnType<typeof briefExample>;
  updated: boolean;
  toggle: () => void;
}) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'error'>('idle');
  const [expanded, setExpanded] = useState<number | null>(null);
  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(brief.draft);
      setCopy('copied');
    } catch {
      setCopy('error');
    }
  }
  return (
    <div className="xd-pair">
      <aside className="xd-panel">
        <div className="xd-label">筛选条件</div>
        <p className="xd-rules">
          12 月 17–23 日 · 全日制专科在校生
          <br />
          仅线上 · 免费 · 仍可报名
        </p>
        <div className="xd-source-label">
          <h3>公告快照</h3>
          <small>{brief.sources.length} 条 · 虚构资料</small>
        </div>
        {brief.sources.map(([name, body], i) => (
          <div className="xd-source" key={name}>
            <button
              aria-expanded={expanded === i}
              onClick={() => setExpanded(expanded === i ? null : i)}
            >
              <span>[0{i + 1}]</span>
              {name}
              <ChevronDown size={15} />
            </button>
            {expanded === i && <p>{body}</p>}
          </div>
        ))}
        <button className="xd-button xd-action" onClick={toggle}>
          {updated ? <RotateCcw size={15} /> : <RefreshCw size={15} />}
          {updated ? '重置为初稿' : '加入更正与转载'}
        </button>
      </aside>
      <div className="xd-panel xd-report">
        <div className="xd-between">
          <h3>
            群消息草稿 <span className="xd-rev">{updated ? 'v2' : 'v1'}</span>
          </h3>
          <button className="xd-button" onClick={copyDraft}>
            {copy === 'copied' ? <Check size={15} /> : <Clipboard size={15} />}
            {copy === 'copied' ? '已复制' : '复制草稿'}
          </button>
        </div>
        {copy === 'error' && (
          <label>
            请手动复制当前草稿
            <textarea readOnly onFocus={(event) => event.target.select()} value={brief.draft} />
          </label>
        )}
        {updated && (
          <p role="status" className="xd-alert">
            原稿已失效 · 北风工坊已改为仅限现场，旧文转载不改变结论。
          </p>
        )}
        <p className="xd-clock">截至 2026 年 12 月 16 日 20:00（北京时间）</p>
        <p>以下活动免费、线上举行，全日制专科在校生可报名。</p>
        {brief.eligible.map((item) => (
          <div key={item.name} className="xd-event">
            <strong>
              {item.name} <small>{item.ref}</small>
            </strong>
            <span>{item.time}</span>
            <small>报名截止　{item.deadline}</small>
          </div>
        ))}
        <div className="xd-review">
          <h3>
            核对清单 <small>仅自己可见 · 不随草稿复制</small>
          </h3>
          <p>
            <b>待核实</b>
            <span>星桥实验课 · 费用另行通知，需确认是否免费 [03]</span>
          </p>
          <p>
            <b>排除</b>
            <span>云杉共学 · 限全日制本科生和研究生 [02]</span>
          </p>
          {updated && (
            <p>
              <b>排除</b>
              <span>北风工坊 · 主办方已取消线上入口 [01][05][06]</span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function Analysis() {
  const file = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<ReturnType<typeof analyze> | null>(() => analyze(sampleCsv));
  const [filename, setFilename] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [manual, setManual] = useState(false);
  const request = useRef(0);
  async function share(image: boolean) {
    if (!data || saving) return;
    const current = request.current;
    setSaving(true);
    setManual(false);
    setNotice('');
    try {
      if (image) {
        const png = await attendancePng(data);
        if (request.current === current) saveBlobDownload(png, '活动到场复盘.png');
      } else {
        await navigator.clipboard.writeText(summary(data));
      }
      if (request.current === current) setNotice(image ? '已请求下载复盘图。' : '汇报文字已复制。');
    } catch {
      if (request.current === current) {
        setNotice(image ? '生成图片失败，请改用复制汇报。' : '请手动复制下方汇报。');
        setManual(!image);
      }
    } finally {
      if (request.current === current) setSaving(false);
    }
  }
  async function load(source?: File) {
    const current = ++request.current;
    setSaving(false);
    setManual(false);
    setNotice('');
    setError('');
    setData(null);
    setFilename(source?.name ?? '');
    try {
      const text = source ? await readCsvFile(source) : sampleCsv;
      if (current === request.current) setData(analyze(text));
    } catch (e) {
      if (current === request.current) setError(e instanceof Error ? e.message : '无法读取表格。');
    }
  }
  return (
    <div className="xd-pair">
      <aside className="xd-panel">
        <div className="xd-label">数据来源</div>
        <p className="xd-file">
          <FileText size={20} />
          {filename || '往期活动.csv · 示例'}
        </p>
        <input
          type="file"
          hidden
          ref={file}
          aria-label="选择本地 CSV"
          accept=".csv,text/csv"
          onChange={(event) => {
            const selected = event.target.files?.[0];
            event.target.value = '';
            if (selected) void load(selected);
          }}
        />
        <button className="xd-button xd-action" onClick={() => file.current?.click()}>
          <FileUp size={15} />
          选择本地 CSV
        </button>
        <p className="xd-spec">
          UTF-8 编码，最多 80 KiB、300 行。每个活动一行，列名为「活动」「报名人数」「到场人数」。
        </p>
        <div className="xd-tools">
          <button className="xd-button" onClick={() => downloadCsv('往期活动.csv', sampleRows)}>
            <Download size={15} />
            下载样表
          </button>
          {filename && (
            <button className="xd-button" onClick={() => void load()}>
              <RotateCcw size={15} />
              恢复样例
            </button>
          )}
        </div>
        {data && (
          <div className="xd-share">
            <button
              className="xd-button xd-primary"
              disabled={saving}
              onClick={() => void share(true)}
            >
              <Download size={15} />
              导出复盘图
            </button>
            <button className="xd-button" disabled={saving} onClick={() => void share(false)}>
              <Clipboard size={15} />
              复制汇报
            </button>
            <small>
              PNG 竖图 ·{' '}
              {data.rows.length > reportLimit
                ? '明细仅含到场率前 ' + reportLimit + ' 场'
                : '含全部场次明细'}
            </small>
            {notice && <p role="status">{notice}</p>}
            {manual && (
              <textarea
                aria-label="汇报文字"
                readOnly
                value={summary(data)}
                onFocus={(e) => e.target.select()}
              />
            )}
          </div>
        )}
      </aside>
      <div className="xd-panel xd-report">
        {error ? (
          <p className="xd-alert" role="alert">
            {error}
          </p>
        ) : !data ? (
          <p role="status">读取中…</p>
        ) : (
          <>
            <h3>
              {data.sample ? '示例数据' : '当前表格'} · {data.rows.length} 场活动
            </h3>
            <div className="xd-stats">
              <div>
                <small>报名人次</small>
                <strong>{data.total}</strong>
              </div>
              <div>
                <small>到场人次</small>
                <strong>{data.arrived}</strong>
              </div>
              <div>
                <small>未到场人次</small>
                <strong>{data.missed}</strong>
              </div>
              <div>
                <small>整体到场率</small>
                <strong>{rate(data.arrived, data.total)}</strong>
              </div>
            </div>
            {data.signals.length > 0 && (
              <div className="xd-contrast">
                {data.signals.map((signal) => (
                  <div key={signal.label}>
                    <small>{comparisonLabel(signal)}</small>
                    <strong>
                      {signal.activity}
                      {signal.count > 1 ? '等' : ''}
                    </strong>
                    <b>{signal.value}</b>
                  </div>
                ))}
              </div>
            )}
            <p className="xd-next">
              <b>建议 </b>
              {data.suggestions}
            </p>
            <div className="xd-between">
              <h3>到场率排行</h3>
              <small>到场 / 报名</small>
            </div>
            <p className="xd-insight">{data.insight}</p>
            {data.rows.map((row) => (
              <div className="xd-bar" key={row.name}>
                <div className="xd-between">
                  <span>{row.name}</span>
                  <small>
                    {row.present} / {row.enrolled}
                  </small>
                </div>
                <div>
                  <div className="xd-track">
                    <div style={{ width: Math.max(0, row.ratio * 100) + '%' }} />
                  </div>
                  <b>{rate(row.present, row.enrolled)}</b>
                </div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
