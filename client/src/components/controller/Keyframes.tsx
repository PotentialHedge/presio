// How many keyframes a slide has (a video's or an animation's stops, which Next
// steps through before the next slide), and how far through them it is.
// Counted by the plugin that steps them: presio.slide.setSteps / setStepCounts.

import { Diamond } from "lucide-react";
import { cn } from "@/lib/utils";
import type { StepProgress } from "@/lib/plugins/host";

/** More than this and a mark for each would crowd the card's header. */
const MAX_MARKS = 10;

const keyframes = (count: number) => `${count} keyframe${count === 1 ? "" : "s"}`;

const explain = (count: number) =>
  `This slide has ${keyframes(count)}: Next steps through ${count === 1 ? "it" : "them"} before moving to the next slide`;

/** Beside the Current Slide card's title: a mark per keyframe, filled once reached. */
export function KeyframeProgress({ index, count }: StepProgress) {
  return (
    <span
      data-testid="keyframe-progress"
      title={explain(count)}
      className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
    >
      {count <= MAX_MARKS && (
        <span aria-hidden className="inline-flex shrink-0 items-center gap-0.5">
          {Array.from({ length: count }, (_, i) => (
            <Diamond key={i} size={10} className={cn("transition-colors", i < index ? "fill-primary text-primary" : "text-muted-foreground/70")} />
          ))}
        </span>
      )}
      <span className="truncate tabular-nums">{index ? `Keyframe ${index} of ${count}` : keyframes(count)}</span>
    </span>
  );
}

/** Beside the Next Slide card's title. */
export function KeyframeCount({ count }: { count: number }) {
  return (
    <span
      data-testid="keyframe-count"
      title={explain(count)}
      className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
    >
      <Diamond aria-hidden size={10} className="shrink-0 fill-current" />
      <span className="truncate tabular-nums">{keyframes(count)}</span>
    </span>
  );
}

/** On a thumbnail's corner. */
export function KeyframeBadge({ count }: { count: number }) {
  return (
    <span
      data-testid="keyframe-badge"
      role="img"
      aria-label={keyframes(count)}
      title={explain(count)}
      className="absolute bottom-1 right-1 z-10 inline-flex items-center gap-0.5 rounded bg-black/70 px-1 py-0.5 text-[10px] font-medium leading-none tabular-nums text-white"
    >
      <Diamond aria-hidden size={8} className="fill-current" />
      {count}
    </span>
  );
}
