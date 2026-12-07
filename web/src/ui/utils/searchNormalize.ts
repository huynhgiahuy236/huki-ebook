/**
 * Chuẩn hóa chuỗi tìm kiếm tiếng Việt:
 * - Xóa dấu tiếng Việt (NFD + đ/Đ -> d)
 * - Chuyển về chữ thường
 * - Xóa khoảng trắng đầu/cuối và gộp nhiều khoảng trắng liên tiếp
 */
export function normalizeSearchText(input: unknown): string {
  if (input === null || input === undefined) return '';
  return String(input)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Kiểm tra từ khóa tìm kiếm có khớp bất kỳ trường nào không (không phân biệt hoa/thường, dấu tiếng Việt, khoảng trắng thừa).
 */
export function matchesNormalizedSearch(query: string, ...fields: unknown[]): boolean {
  const q = normalizeSearchText(query);
  if (!q) return true;
  const qCompact = q.replace(/\s+/g, '');
  return fields.some((field) => {
    const norm = normalizeSearchText(field);
    if (norm.includes(q)) return true;
    return qCompact.length > 0 && norm.replace(/\s+/g, '').includes(qCompact);
  });
}
