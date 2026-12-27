import { producePicture } from "@/lib/insights/produce";

/**
 * Milestone 66 -- the picture that goes with a product, on a soft tile. It only illustrates: the product's name is
 * always written beside it, so the picture is hidden from screen readers.
 */
export function ProductPicture({ name, size = 40, className = "" }: { name: string; size?: number; className?: string }) {
  return (
    <span aria-hidden className={`inline-flex shrink-0 items-center justify-center bg-[#EEF5EF] ${className.includes("rounded") ? "" : "rounded-xl"} ${className}`} style={{ width: size, height: size }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- small static webp files served from public/produce */}
      <img src={producePicture(name)} alt="" width={Math.round(size * 0.78)} height={Math.round(size * 0.78)} loading="lazy" decoding="async" />
    </span>
  );
}
