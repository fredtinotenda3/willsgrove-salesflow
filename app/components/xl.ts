/** The shared spreadsheet look. Kept outside the client module so server pages can read it too. */
export const XL = {
  wrap: "overflow-x-auto",
  table: "w-full border-collapse text-xs tabular-nums",
  th: "border border-[#D9DED9] bg-[#EEF2EE] px-2 py-1.5 text-center text-[11px] font-semibold text-[#17251E] whitespace-nowrap",
  td: "border border-[#E3E7E3] px-2 py-1 text-center align-middle text-[#26352D]",
  tdLeft: "border border-[#E3E7E3] px-2 py-1 text-left align-middle text-[#26352D]",
  num: "border border-[#D9DED9] bg-[#F5F7F5] px-2 py-1 text-center text-[11px] font-semibold text-gray-500 w-10",
  row: "h-8 even:bg-[#FAFBFA] hover:bg-[#F1F6F2]",
};
