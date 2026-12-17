"use client";

import { memo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { useFormat } from "@/hooks/use-format";

export type TableColumn<T> = {
  id: string;
  header: string;
  cell: (row: T) => ReactNode;
  className?: string;
  headerClassName?: string;
  /**
   * Cap the cell width and clip overflowing content with an ellipsis. Use for
   * free-text columns (descriptions, labels) where an imported value can be
   * hundreds of characters long with no breakable space — otherwise the cell
   * would widen the table past its container.
   */
  truncate?: boolean;
  /** Full text shown as a native tooltip when the cell is truncated. */
  title?: (row: T) => string;
};

type DataTableProps<T> = {
  /** Must be referentially stable (useMemo) so rows can skip re-rendering. */
  columns: TableColumn<T>[];
  data: T[];
  /** Must be stable (useCallback / state setter). */
  onEdit?: (row: T) => void;
  /** Must be stable (useCallback / state setter). */
  onDelete?: (row: T) => void;
  emptyText?: string;
  keyExtractor: (row: T) => string;
  /** Rows per page (default 50). Only one page is ever rendered. */
  pageSize?: number;
  /** Optional row selection (bulk edits). Callbacks must be stable. */
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (id: string) => void;
  onSelectPage?: (ids: string[], select: boolean) => void;
};

export const DEFAULT_PAGE_SIZE = 50;

// ─────────────────────────────────────────────────────────────────────────────
// Performance: only the current page is rendered (thousands of rows used to be
// rendered at once — every keystroke or save re-rendered all of them), and each
// row is memoised: when one transaction changes, only that row re-renders.
// To reset the page when filters change, give the table a `key` built from them.
// ─────────────────────────────────────────────────────────────────────────────

type RowProps<T> = {
  row: T;
  rowId: string;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
  selectLabel: string;
  columns: TableColumn<T>[];
  onEdit?: (row: T) => void;
  onDelete?: (row: T) => void;
  editLabel: string;
  deleteLabel: string;
};

function DataRowInner<T>({
  row, rowId, selected, onToggleSelect, selectLabel, columns, onEdit, onDelete, editLabel, deleteLabel,
}: RowProps<T>) {
  const hasActions = Boolean(onEdit ?? onDelete);
  return (
    <TableRow className={cn("hover:bg-muted/30 transition-colors", selected && "bg-primary/5")} data-state={selected ? "selected" : undefined}>
      {onToggleSelect && (
        <TableCell className="w-10 py-3">
          <input
            type="checkbox"
            className="h-4 w-4 cursor-pointer accent-primary"
            checked={Boolean(selected)}
            onChange={() => onToggleSelect(rowId)}
            aria-label={selectLabel}
          />
        </TableCell>
      )}
      {columns.map((col) => (
        <TableCell key={col.id} className={cn("py-3 text-sm", col.className)}>
          {col.truncate ? (
            <div className="max-w-37.5 truncate sm:max-w-75 lg:max-w-md" title={col.title?.(row)}>
              {col.cell(row)}
            </div>
          ) : (
            col.cell(row)
          )}
        </TableCell>
      ))}
      {hasActions && (
        <TableCell className="py-3 text-right">
          <div className="flex items-center justify-end gap-1">
            {onEdit && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 cursor-pointer text-muted-foreground hover:text-foreground"
                onClick={() => onEdit(row)}
                aria-label={editLabel}
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            )}
            {onDelete && (
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 cursor-pointer text-muted-foreground hover:text-expense"
                onClick={() => onDelete(row)}
                aria-label={deleteLabel}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
        </TableCell>
      )}
    </TableRow>
  );
}

const DataRow = memo(DataRowInner) as typeof DataRowInner;

export function DataTable<T>({
  columns,
  data,
  onEdit,
  onDelete,
  emptyText,
  keyExtractor,
  pageSize = DEFAULT_PAGE_SIZE,
  selectedIds,
  onToggleSelect,
  onSelectPage,
}: DataTableProps<T>) {
  const tc = useTranslations("common");
  const fmt = useFormat();
  const hasActions = Boolean(onEdit ?? onDelete);
  const [requestedPage, setPage] = useState(0);

  const pageCount = Math.max(1, Math.ceil(data.length / pageSize));
  // Clamp when the data shrinks (e.g. after deleting the last row of a page).
  const page = Math.min(requestedPage, pageCount - 1);
  const from = page * pageSize;
  const visible = data.slice(from, from + pageSize);
  const selectable = Boolean(onToggleSelect);
  const pageIds = selectable ? visible.map(keyExtractor) : [];
  const pageAllSelected = selectable && pageIds.length > 0 && pageIds.every((id) => selectedIds?.has(id));

  return (
    <div className="rounded-xl border border-border overflow-hidden">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            {selectable && (
              <TableHead className="w-10 py-3">
                <input
                  type="checkbox"
                  className="h-4 w-4 cursor-pointer accent-primary"
                  checked={pageAllSelected}
                  onChange={() => onSelectPage?.(pageIds, !pageAllSelected)}
                  aria-label={tc("selectPage")}
                />
              </TableHead>
            )}
            {columns.map((col) => (
              <TableHead
                key={col.id}
                className={cn(
                  "text-xs font-semibold tracking-wider uppercase text-muted-foreground py-3",
                  col.headerClassName
                )}
              >
                {col.header}
              </TableHead>
            ))}
            {hasActions && (
              <TableHead className="text-xs font-semibold tracking-wider uppercase text-muted-foreground py-3 text-right w-22.5">
                {tc("actions")}
              </TableHead>
            )}
          </TableRow>
        </TableHeader>

        <TableBody>
          {data.length === 0 ? (
            <TableRow>
              <TableCell
                colSpan={columns.length + (hasActions ? 1 : 0) + (selectable ? 1 : 0)}
                className="h-24 text-center text-sm text-muted-foreground"
              >
                {emptyText ?? tc("noRecords")}
              </TableCell>
            </TableRow>
          ) : (
            visible.map((row) => (
              <DataRow
                key={keyExtractor(row)}
                row={row}
                rowId={keyExtractor(row)}
                selected={selectedIds?.has(keyExtractor(row))}
                onToggleSelect={onToggleSelect}
                selectLabel={tc("selectRow")}
                columns={columns}
                onEdit={onEdit}
                onDelete={onDelete}
                editLabel={tc("edit")}
                deleteLabel={tc("delete")}
              />
            ))
          )}
        </TableBody>
      </Table>

      {pageCount > 1 && (
        <nav
          aria-label={tc("pagination")}
          className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground"
        >
          <span>
            {tc("rangeOf", {
              from: fmt.number(from + 1, 0),
              to: fmt.number(from + visible.length, 0),
              total: fmt.number(data.length, 0),
            })}
          </span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 cursor-pointer"
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              {tc("previous")}
            </Button>
            <span className="tabular-nums px-1">
              {tc("pageOf", { page: page + 1, count: pageCount })}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 cursor-pointer"
              disabled={page >= pageCount - 1}
              onClick={() => setPage(page + 1)}
            >
              {tc("next")}
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
