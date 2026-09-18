import { PIPELINE_STAGES } from "@ai-drama/pipeline";

type Props = {
  currentStage: string;
  checkpointCompleted?: string[];
};

export function StageProgress({ currentStage, checkpointCompleted }: Props) {
  const done = new Set(checkpointCompleted ?? []);
  const idx = PIPELINE_STAGES.indexOf(
    currentStage as (typeof PIPELINE_STAGES)[number],
  );
  return (
    <div className="stages" aria-label="Pipeline stages">
      {PIPELINE_STAGES.map((s, i) => {
        const isCurrent = s === currentStage;
        const isDone = done.has(s) || (idx >= 0 && i < idx);
        return (
          <span
            key={s}
            className={`stage-pill ${isCurrent ? "current" : isDone ? "done" : "todo"}`}
            title={s}
          >
            {s.replace(/_/g, " ")}
          </span>
        );
      })}
    </div>
  );
}
