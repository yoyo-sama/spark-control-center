import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

interface LogEntry {
  type: string;
  text: string;
  time?: string;
}

interface Props {
  deployId: string;
  onDone: () => void;
}

const logColors: Record<string, string> = {
  error: 'text-red-500',
  cmd: 'text-amber-600 dark:text-amber-400',
  success: 'text-emerald-600 dark:text-emerald-400',
  info: 'text-sky-600 dark:text-sky-400',
  output: 'text-muted',
};

export default function DeployLog({ deployId, onDone }: Props) {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [status, setStatus] = useState<string>('running');
  const [copied, setCopied] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const es = new EventSource(`/api/events/deploy/${deployId}`);

    es.onmessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.type === 'status') {
        setStatus(data.text);
        if (data.text !== 'running') {
          es.close();
        }
      } else {
        setLogs(prev => [...prev, data]);
      }
    };

    es.onerror = () => {
      setStatus('error');
      es.close();
    };

    return () => es.close();
  }, [deployId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  const handleCopyLogs = async () => {
    const text = logs.map(l => l.text).join('\n');
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const statusLabel = status === 'running' ? 'In progress' : status === 'success' ? 'Completed' : 'Failed';
  const statusColor =
    status === 'success'
      ? 'text-emerald-600 dark:text-emerald-400'
      : status === 'error'
        ? 'text-red-500'
        : 'text-sky-600 dark:text-sky-400';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Deploy logs">
      <div className="bg-elevated border border-line rounded-xl shadow-2xl w-full max-w-3xl max-h-[80vh] mx-4 flex flex-col">
        <div className="px-6 h-16 border-b border-line flex justify-between items-center shrink-0">
          <div className="flex items-center gap-3">
            <h2 className="text-[16px] leading-6 font-semibold tracking-tight">Deploy logs</h2>
            <span className={`text-xs font-medium inline-flex items-center gap-1.5 ${statusColor}`}>
              {status === 'running' && <Loader2 size={12} className="animate-spin" />}
              {statusLabel}
            </span>
          </div>
          <div className="flex gap-2">
            <button
              onClick={handleCopyLogs}
              disabled={logs.length === 0}
              className="px-3 h-8 rounded-lg border border-line text-xs font-medium hover:bg-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/20"
            >
              {copied ? 'Copied!' : 'Copy logs'}
            </button>
            <button
              onClick={onDone}
              className="px-3 h-8 rounded-lg border border-line text-xs font-medium hover:bg-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/20"
            >
              Close
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-4 font-mono text-xs leading-relaxed">
          {logs.length === 0 && status === 'running' && (
            <div className="text-muted">Waiting for logs...</div>
          )}
          {logs.map((log, i) => (
            <div key={i} className={`whitespace-pre-wrap ${logColors[log.type] ?? 'text-muted'}`}>
              {log.text}
            </div>
          ))}
          {status === 'running' && logs.length > 0 && (
            <div className="inline-flex items-center gap-1.5 text-muted mt-1">
              <Loader2 size={11} className="animate-spin" />
              Running...
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>
    </div>
  );
}
