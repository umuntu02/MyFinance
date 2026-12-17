"use client";

import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  type TooltipContentProps,
} from "recharts";
import { useTranslations } from "next-intl";
import type { Formatter } from "@/lib/format";
import { useFormat } from "@/hooks/use-format";
import { useMounted } from "@/hooks/use-mounted";

export type SavingsBarDatum = {
  /** Period key "YYYY-MM". */
  month: string;
  netSavings: number;
};

type Props = {
  data: SavingsBarDatum[];
  height?: number;
};

function ChartTooltip({
  active,
  payload,
  label,
  fmt,
  netLabel,
}: TooltipContentProps & { fmt: Formatter; netLabel: string }) {
  if (!active || !payload?.length) return null;
  const value = payload[0].value as number;
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-md text-xs">
      <p className="font-semibold text-foreground mb-1">{fmt.period(String(label ?? ""))}</p>
      <p className={value >= 0 ? "text-income font-medium" : "text-expense font-medium"}>
        {netLabel}: {fmt.money(value)}
      </p>
    </div>
  );
}

export function SavingsBarChart({ data, height = 260 }: Props) {
  const mounted = useMounted();
  const fmt = useFormat();
  const t = useTranslations("charts");

  if (!mounted) {
    return <div style={{ height }} className="animate-pulse rounded-xl bg-muted" />;
  }

  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }} barSize={28}>
        <CartesianGrid
          strokeDasharray="3 3"
          stroke="var(--border)"
          vertical={false}
        />
        <XAxis
          dataKey="month"
          tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
          axisLine={false}
          tickLine={false}
          tickFormatter={(v) => fmt.monthShort(String(v))}
        />
        <YAxis
          tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
          axisLine={false}
          tickLine={false}
          width={64}
          tickFormatter={(v) => fmt.moneyCompact(Number(v))}
        />
        <Tooltip
          content={(props) => <ChartTooltip {...props} fmt={fmt} netLabel={t("netSavings")} />}
          cursor={{ fill: "var(--muted)", opacity: 0.4 }}
        />
        <ReferenceLine y={0} stroke="var(--border)" strokeWidth={1} />
        <Bar
          dataKey="netSavings"
          name={t("netSavings")}
          fill="var(--sidebar)"
          radius={[4, 4, 0, 0]}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}
