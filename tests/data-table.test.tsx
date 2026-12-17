import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import fr from "@/messages/fr.json";
import { DataTable, DEFAULT_PAGE_SIZE, type TableColumn } from "@/components/shared/data-table";

type Row = { id: string; label: string; amount: number };

const rows: Row[] = Array.from({ length: 5000 }, (_, i) => ({
  id: `r${i}`,
  label: `Fictive row ${i}`,
  amount: i / 100,
}));

const columns: TableColumn<Row>[] = [
  { id: "label", header: "Label", cell: (r) => r.label },
  { id: "amount", header: "Amount", cell: (r) => r.amount },
];

function render(data: Row[]) {
  return renderToString(
    <NextIntlClientProvider locale="fr" messages={fr}>
      <DataTable columns={columns} data={data} keyExtractor={(r) => r.id} onEdit={() => {}} onDelete={() => {}} />
    </NextIntlClientProvider>,
  );
}

describe("DataTable with 5 000 rows", () => {
  it("renders a single page, not every row", () => {
    const html = render(rows);
    const bodyRows = (html.match(/<tr/g) ?? []).length - 1; // minus header row
    expect(bodyRows).toBe(DEFAULT_PAGE_SIZE);
    expect(html).toContain("Fictive row 0");
    expect(html).not.toContain("Fictive row 50<");
    expect(html.replace(/[  ]/g, " ")).toContain("1–50 sur 5 000");
  });

  it("renders well under the 300 ms interface budget", () => {
    render(rows); // warm-up
    const t0 = performance.now();
    render(rows);
    expect(performance.now() - t0).toBeLessThan(300);
  });
});
