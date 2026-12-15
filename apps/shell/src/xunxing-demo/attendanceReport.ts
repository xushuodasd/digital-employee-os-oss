import { comparisonLabel, rate, type AnalysisReport } from './scenarios';

export const reportLimit = 10;

// A single phone-friendly image. All calculations cover the entire input, even
// when only the first ten rows of the ranking fit on the sheet.
export async function attendancePng(report: AnalysisReport): Promise<Blob> {
  const rows = report.rows.slice(0, reportLimit);
  const end = 990 + rows.length * 86;
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = end + 316;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建图片');
  const ink = '#101D38',
    muted = '#576986',
    purple = '#6848D9',
    green = '#14604F',
    mint = '#8DF0D7';
  const rect = (x: number, y: number, w: number, h: number, color: string, radius = 0) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fill();
  };
  const text = (
    value: string | number,
    x: number,
    y: number,
    size: number,
    color: string,
    width: number,
    weight = 500,
    align: CanvasTextAlign = 'left',
  ) => {
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.font = `${weight} ${size}px "Segoe UI","Microsoft YaHei",sans-serif`;
    ctx.fillText(String(value), x, y, width);
  };
  const nameText = (name: string, x: number, y: number, size: number, width: number) => {
    // Do not shrink long names into illegible text or split Unicode surrogate pairs.
    const chars = Array.from(name);
    ctx.font = `700 ${size}px "Segoe UI","Microsoft YaHei",sans-serif`;
    if (ctx.measureText(name).width > width) {
      // Activity titles often share a prefix with a session number at the end.
      const suffix = '…' + chars.slice(-3).join('');
      let result = '';
      for (const char of chars) {
        if (ctx.measureText(result + char + suffix).width > width) break;
        result += char;
      }
      name = result + suffix;
    }
    text(name, x, y, size, ink, width, 700);
  };

  rect(0, 0, 1080, canvas.height, '#FFFFFF');
  const sky = ctx.createLinearGradient(0, 0, 1050, 530);
  sky.addColorStop(0, '#0F1B36');
  sky.addColorStop(0.54, '#172346');
  sky.addColorStop(1, '#44358C');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 1080, 530);

  // The ring uses the unrounded attendance fraction.
  const ring = (r: number, w: number, color: string, arc = 1) => {
    ctx.beginPath();
    ctx.arc(849, 230, r, -Math.PI / 2, Math.PI * (arc * 2 - 0.5));
    ctx.lineWidth = w;
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  ring(144, 2, '#6967ac');
  ring(119, 25, '#56568B');
  if (report.arrived) ring(119, 25, mint, report.arrived / report.total);
  text(report.rows.length, 849, 240, 70, '#FFFFFF', 130, 700, 'center');
  text('场活动', 849, 287, 28, '#DCE6FF', 130, 500, 'center');
  rect(64, 51, 12, 25, mint, 5);
  rect(83, 36, 12, 40, mint, 5);
  rect(102, 44, 12, 32, mint, 5);
  text('七曜  /  巡星', 134, 73, 33, '#FFFFFF', 310, 700);
  text(report.sample ? '示例数据' : '活动汇总', 1016, 71, 28, '#CCE5FF', 268, 500, 'right');
  text('活动到场复盘', 62, 186, 72, '#FFFFFF', 605, 700);
  text(report.total ? rate(report.arrived, report.total) : '—', 58, 342, 135, mint, 400, 700);
  text('整体到场率', 488, 334, 32, '#DBE6FF', 182);
  rect(64, 397, 952, 2, '#526080');
  ['报名人次', '到场人次', '未到场人次'].forEach((label, index) => {
    const x = 64 + 330 * index;
    text(label, x, 447, 27, '#D4DCF5', 270);
    text([report.total, report.arrived, report.missed][index]!, x, 504, 50, '#FFFFFF', 280, 700);
  });

  if (report.signals.length) {
    report.signals.forEach((item, i) => {
      const x = i === 0 ? 64 : 553;
      const color = i === 0 ? purple : green;
      rect(x, 584, 463, 225, i === 0 ? '#F1EEFF' : '#E3F8F2', 26);
      text(comparisonLabel(item), x + 32, 638, 29, color, 399, 600);
      nameText(item.activity, x + 32, 703, 39, 399);
      text(item.value, x + 30, 774, 62, color, 399, 700);
    });
  } else {
    rect(64, 584, 952, 225, '#E3F8F2', 26);
    text(report.total ? '本次没有未到场记录' : '本次没有报名记录', 100, 680, 46, ink, 880, 700);
    text(
      report.total ? '有报名的活动均全员到场。' : '报名人次为零，无法计算到场率。',
      100,
      748,
      34,
      green,
      870,
    );
  }

  text('活动明细', 64, 898, 44, ink, 250, 700);
  const order =
    report.rows.length > reportLimit
      ? '按到场率降序 · 仅展示前 ' + reportLimit + ' 场'
      : '按到场率降序';
  text(order, 1016, 894, 28, muted, 660, 500, 'right');
  text('活动', 64, 966, 29, muted, 250);
  const columns = [510, 661, 845, 1016];
  ['报名', '到场', '到场率', '未到场'].forEach((s, i) =>
    text(s, columns[i]!, 966, 29, muted, 146, 500, 'right'),
  );
  rows.forEach((row, i) => {
    const y = 990 + i * 86;
    rect(64, y, 952, 2, '#E1E8F0');
    nameText(row.name, 64, y + 55, 33, 300);
    const values = [row.enrolled, row.present, rate(row.present, row.enrolled), row.missed];
    values.forEach((v, j) =>
      text(
        v,
        columns[j]!,
        y + 55,
        34,
        j === 2 ? purple : j === 3 ? green : ink,
        j === 2 ? 165 : 137,
        600,
        'right',
      ),
    );
  });
  rect(64, end, 952, 2, '#E1E8F0');
  text('下一步建议', 64, end + 76, 35, purple, 612, 700);
  report.suggestions.forEach((line, i) => text(line, 64, end + 135 + i * 49, 34, ink, 950));
  rect(0, end + 230, 1080, 86, '#F0F4F9');
  text(
    '整体到场率 = 总到场 ÷ 总报名      未到场人次 = 报名 − 到场',
    540,
    end + 284,
    28,
    muted,
    964,
    500,
    'center',
  );
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('图片生成失败'))),
      'image/png',
    ),
  );
}
