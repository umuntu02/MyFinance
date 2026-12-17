"use client";

import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  type TooltipContentProps,
} from "recharts";
import { useTranslations } from "next-intl";
import type { ChartDataPoint } from "@/types";
import type { Formatter } from "@/lib/format";
import { useFormat } from "@/hooks/use-format";
import { useMounted } from "@/hooks/use-mounted";

type Props = {
  /** `month` holds a period key: "YYYY-MM" (month view) or "YYYY" (year view). */
  data: ChartDataPoint[];
  height?: number;
};

function ChartTooltip({ active, payload, label, fmt }: TooltipContentProps & { fmt: Formatter }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-md text-xs">
      <p className="font-semibold text-foreground mb-1.5">{fmt.period(String(label ?? ""))}</p>
      {payload.map((p, i) => (
        <p key={i} className="flex gap-2 items-center">
          <span
            className="inline-block h-2 w-2 rounded-full shrink-0"
            style={{ background: p.color }}
          />
          <span className="text-muted-foreground">{p.name}:</span>
          <span className="font-medium text-foreground">{fmt.money((p.value ?? 0) as number)}</span>
        </p>
      ))}
    </div>
  );
}

export function IncomeVsExpensesChart({ data, height = 260 }: Props) {
  const mounted = useMounted();
  const fmt = useFormat();
  const t = useTranslations("charts");

  if (!mounted) {
    return <div style={{ height }} className="animate-pulse rounded-xl bg-muted" />;
  }

  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="incomeGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%"  stopColor="var(--income)"  stopOpacity={0.18} />
            <stop offset="95%" stopColor="var(--income)"  stopOpacity={0} />
          </linearGradient>
          <linearGradient id="expenseGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%"  stopColor="var(--expense)" stopOpacity={0.18} />
            <stop offset="95%" stopColor="var(--expense)" stopOpacity={0} />
          </linearGradient>
        </defs>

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
          tickFormatter={(v) => fmt.period(String(v))}
        />
        <YAxis
          tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
          axisLine={false}
          tickLine={false}
          width={64}
          tickFormatter={(v) => fmt.moneyCompact(Number(v))}
        />
        <Tooltip content={(props) => <ChartTooltip {...props} fmt={fmt} />} />
        <Legend
          wrapperStyle={{ fontSize: 12, paddingTop: 8 }}
          iconType="circle"
          iconSize={8}
        />
        <Area
          type="monotone"
          dataKey="income"
          name={t("income")}
          stroke="var(--income)"
          strokeWidth={2}
          fill="url(#incomeGrad)"
          dot={false}
          activeDot={{ r: 4, fill: "var(--income)" }}
        />
        <Area
          type="monotone"
          dataKey="expenses"
          name={t("expenses")}
          stroke="var(--expense)"
          strokeWidth={2}
          fill="url(#expenseGrad)"
          dot={false}
          activeDot={{ r: 4, fill: "var(--expense)" }}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
