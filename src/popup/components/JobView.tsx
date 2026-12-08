import { isActivePhase, type JobStatus } from "../../messages/job";
import { cancelJob, dismissJob, fail } from "../actions";
import { mb } from "../format";

/** The running or finished job; replaces the other views while it exists. */
export function JobView({ job }: { job: JobStatus }) {
  const { jobId } = job;
  return (
    <section class="card job">
      <div class="filename">{job.filename}</div>
      <JobBody job={job} />
      <div class="actions">
        {isActivePhase(job.phase) ? (
          <button
            type="button"
            class="ghost"
            onClick={() => {
              cancelJob(jobId).catch(fail);
            }}
          >
            Cancel
          </button>
        ) : (
          <button
            type="button"
            class="primary"
            onClick={() => {
              dismissJob(jobId).catch(fail);
            }}
          >
            OK
          </button>
        )}
      </div>
    </section>
  );
}

function JobBody({ job }: { job: JobStatus }) {
  switch (job.phase) {
    case "starting":
      return <p class="muted pulse">Starting...</p>;
    case "fetching": {
      const pct = job.total > 0 ? (job.done / job.total) * 100 : 0;
      return (
        <>
          <div
            class="bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct)}
          >
            <div class="bar-fill" style={{ width: `${pct.toFixed(1)}%` }} />
          </div>
          <div class="progress-row">
            <p class="progress-text">
              {`${String(job.done)}/${String(job.total)} segments, ${mb(job.bytes)}`}
            </p>
            <span class="pct">{`${pct.toFixed(0)}%`}</span>
          </div>
        </>
      );
    }
    case "saving":
      return <p class="muted pulse">Saving the file...</p>;
    case "done":
      return <p class="ok">Done. The file is in Downloads.</p>;
    case "cancelled":
      return <p class="muted">Cancelled. No file was written.</p>;
    case "failed":
      return (
        <>
          <p class="error">{`Failed: ${job.reason}`}</p>
          {job.failures.length > 0 && (
            <ul class="failures">
              {job.failures.map((f) => (
                <li key={`${String(f.index)}:${f.url}`}>
                  {f.index >= 0 ? `${f.label}: ${f.error}` : f.error}
                  <small>{f.url}</small>
                </li>
              ))}
            </ul>
          )}
        </>
      );
  }
}
