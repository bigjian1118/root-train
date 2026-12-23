/** 本地日期戳 YYYYMMDD，用于导出文件名。 */
export function csvDateStamp(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}${month}${day}`;
}

/**
 * 前端 CSV 下载工具：只负责编码与触发浏览器下载，不包含业务字段。
 * 统一加 BOM，避免 Excel 打开中文乱码；所有单元格加引号并转义内部引号。
 */
export function downloadCsv(
  filename: string,
  rows: (string | number | null | undefined)[][],
): void {
  const escapeCell = (value: string | number | null | undefined): string => {
    const text = value == null ? '' : String(value);
    return `"${text.replace(/"/g, '""')}"`;
  };
  const content = `\uFEFF${rows.map((row) => row.map(escapeCell).join(',')).join('\r\n')}`;
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.replace(/[\\/:*?"<>|]/g, '_');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
