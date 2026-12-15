import { Download } from 'lucide-react';
import type { ReactNode } from 'react';
import { saveBlobDownload } from '../../shell/documentPreview';
import type { Desk } from './hr';

export type DeskViewProps = {
  desk: Desk;
  onChange: (next: Desk) => void;
};

export function ViewHeader({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <header className="hr-view-head">
      <div className="hr-view-title">
        <h2>
          {icon}
          {title}
        </h2>
        <p>{description}</p>
      </div>
      {children}
    </header>
  );
}

export function CsvButton({
  label,
  disabled,
  build,
}: {
  label: string;
  disabled: boolean;
  build: () => { content: string; fileName: string };
}) {
  return (
    <button
      type="button"
      className="hr-export"
      disabled={disabled}
      onClick={() => {
        const { content, fileName } = build();
        saveBlobDownload(new Blob([content], { type: 'text/csv;charset=utf-8' }), fileName);
      }}
    >
      <Download size={15} aria-hidden="true" /> {label}
    </button>
  );
}
