import 'server-only';
import { amsterdamToday, sheetValue, toCsv, type ReportColumn, type ReportRow } from '@/lib/kfcReportColumns';

/*
 * One CSV/XLSX download response, shared by every report export route
 * (api/admin/voorraad-analyse, api/admin/rapporten/query) so a number can
 * never be formatted one way on one route and another way on the next.
 *
 * xlsx is a Node library; it cannot run on the edge runtime — callers must
 * set `export const runtime = 'nodejs'` as voorraad-analyse/route.ts does.
 */
export async function file(name: string, columns: ReportColumn[], rows: ReportRow[], format: string, english: boolean) {
  const stamp = amsterdamToday();
  if (format === 'xlsx') {
    const { utils, write } = await import('xlsx');
    const sheet = utils.aoa_to_sheet([
      columns.map((c) => (english ? c.en : c.nl)),
      ...rows.map((row) => columns.map((c) => sheetValue(row[c.key], c.type))),
    ]);
    sheet['!cols'] = columns.map((c) => ({ wch: c.type === 'text' ? 32 : c.type === 'list' ? 28 : 14 }));
    const book = utils.book_new();
    utils.book_append_sheet(book, sheet, name.slice(0, 31));
    const body = write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    return new Response(new Uint8Array(body), { headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${name}-${stamp}.xlsx"`, 'Cache-Control': 'no-store',
    } });
  }
  return new Response(toCsv(columns, rows, english), { headers: {
    'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}-${stamp}.csv"`, 'Cache-Control': 'no-store',
  } });
}
