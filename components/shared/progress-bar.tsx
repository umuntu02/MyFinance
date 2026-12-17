import { useTranslations } from "next-intl";
import { useFormat } from "@/hooks/use-format";
import { cn } from "@/lib/utils";

type ProgressBarProps = {
  value: number;      // 0–100
  saved: number;
  target: number;
  className?: string;
};

export function ProgressBar({
  value,
  saved,
  target,
  className,
}: ProgressBarProps) {
  const fmt = useFormat();
  const tc = useTranslations("common");
  const clamped = Math.min(100, Math.max(0, value));
  const remaining = Math.max(0, target - saved);

  return (
    <div className={cn("space-y-1.5", className)}>
      {/* Track */}
      <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
        <div
          className="h-full rounded-full bg-brand-gold transition-all duration-500"
          style={{ width: `${clamped}%` }}
          role="progressbar"
          aria-valuenow={clamped}
          aria-valuemin={0}
          aria-valuemax={100}
        />
      </div>
      {/* Labels */}
      <div className="flex items-center justify-between text-xs">
        <span className="text-income font-medium">{tc("complete", { percent: fmt.percent(clamped) })}</span>
        <span className="text-expense font-medium">
          {tc("left", { amount: fmt.money(remaining) })}
        </span>
      </div>
    </div>
  );
}
