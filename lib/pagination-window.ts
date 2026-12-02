/** 1 … 4 5 [6] 7 8 … 20 -- always first, last, and two either side of the current page. */
export function pageWindow(page: number, totalPages: number): Array<number | "gap"> {
  const pages = new Set<number>([1, totalPages]);
  for (let p = page - 2; p <= page + 2; p += 1) if (p >= 1 && p <= totalPages) pages.add(p);
  const sorted = [...pages].sort((a, b) => a - b);
  const out: Array<number | "gap"> = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push(sorted[i - 1] + 1 === p - 1 ? p - 1 : "gap");
    out.push(p);
  });
  return out;
}
