import { useEffect, useRef } from 'react';
import clsx from 'clsx';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import type { Job } from '../lib/api';
import { byLabel, jobTitle, dateTime, duration } from '../lib/format';
import { useJob } from '../lib/queries';
import { Spinner } from './ui';

export function JobStatusIcon({ status, className = 'h-4 w-4' }: { status: Job['status']; className?: string }) {
  if (status === 'running') return <Loader2 className={`${className} animate-spin text-sky-400`} />;
  if (status === 'success') return <CheckCircle2 className={`${className} text-emerald-400`} />;
  return <XCircle className={`${className} text-red-400`} />;
}

// Live output of a job; follows the tail while the job runs.
// height: classes of the output (fixed height, or flex-1 inside a column that sets it); className: the frame
export function JobConsole({ jobId, height = 'h-80', className }: { jobId: string; height?: string; className?: string }) {
  const { data: job, isLoading } = useJob(jobId);
  const ref = useRef<HTMLPreElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [job?.log]);

  if (isLoading || !job) return <div className="flex justify-center p-8"><Spinner /></div>;

  return (
    <div className={clsx('overflow-hidden rounded-md border border-line', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-raised/60 px-3 py-2 text-xs">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-zinc-200">
          <JobStatusIcon status={job.status} />
          <span className="font-medium">{jobTitle(job)}</span>
          <span className="text-muted">· {job.hostName}</span>
          {job.packages.length > 0 && <span className="text-muted">· {job.packages.length} paquet(s)</span>}
          {(job.alsoPending?.length ?? 0) > 0 && (
            // installed too while waiting for the next wave (homelab#450)
            <span className="text-amber-300" title={job.alsoPending!.join('\n')}>
              · dont {job.alsoPending!.length} {job.action === 'docker_update' ? 'image(s)' : 'paquet(s)'} en attente de publication
            </span>
          )}
        </span>
        <span className="text-muted">
          {job.by && `par ${byLabel(job.by)} · `}
          {dateTime(job.createdAt)} · {duration(job.createdAt, job.finishedAt)}
          {job.exitCode !== null && job.status !== 'running' && ` · code ${job.exitCode}`}
        </span>
      </div>
      <pre
        ref={ref}
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className={`${height} overflow-auto bg-black/60 p-3 font-mono text-[12px] leading-relaxed text-zinc-300 focus:outline-none focus:ring-1 focus:ring-inset focus:ring-emerald-500/40`}
      >
        {job.log === undefined ? 'Sortie réservée aux comptes opérateur et admin.\n' : job.log || (job.status === 'running' ? 'En attente de la sortie…\n' : '')}
        {job.error && <span className="text-red-400">{`\n✖ ${job.error}\n`}</span>}
        {job.status === 'success' && <span className="text-emerald-400">{'\n✔ Terminé\n'}</span>}
      </pre>
    </div>
  );
}
