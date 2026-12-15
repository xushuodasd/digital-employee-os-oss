import { useState } from 'react';
import { maxCsvBytes, readCsvFile } from './csv';

export default function CsvIntake({
  title,
  columns,
  onImport,
}: {
  title: string;
  columns: string;
  onImport: (source: string) => number;
}) {
  const [source, setSource] = useState('');
  const [feedback, setFeedback] = useState<{ text: string; error: boolean }>();
  const [reading, setReading] = useState(false);

  function accept(content: string) {
    try {
      if (!content.trim()) throw new Error('请先粘贴 CSV 或选择文件。');
      const count = onImport(content);
      setSource('');
      setFeedback({ text: '已导入 ' + count + ' 行。', error: false });
    } catch (error) {
      setFeedback({
        text: error instanceof Error ? error.message : '导入失败，请检查文件。',
        error: true,
      });
    }
  }

  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      <p>表头 {columns}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          accept(source);
        }}
      >
        <label>
          粘贴 CSV
          <textarea
            value={source}
            rows={3}
            maxLength={maxCsvBytes}
            onChange={(event) => setSource(event.target.value)}
          />
        </label>
        <div className="csv-intake-actions">
          <button type="submit" disabled={reading}>
            导入
          </button>
          <label>
            选择 CSV 文件
            <input
              type="file"
              accept=".csv,text/csv,text/plain"
              disabled={reading}
              onChange={async (event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (!file) return;
                setReading(true);
                setFeedback(undefined);
                try {
                  accept(await readCsvFile(file));
                } catch (error) {
                  setFeedback({
                    text: error instanceof Error ? error.message : '无法读取文件。',
                    error: true,
                  });
                } finally {
                  setReading(false);
                }
              }}
            />
          </label>
        </div>
      </form>
      {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    </section>
  );
}
