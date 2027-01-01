import { useState } from "react";
import type { UiProduct } from "../model";
import { resolveMediaUrl } from "@/lib/mediaUrl";
import "./card-gallery.css";

export function CardGallery({ item }: { item: Partial<UiProduct> }) {
  const [hover, setHover] = useState<number | null>(null);
  const photos = Array.from(new Set([
    item.photoUrl, ...(item.imageUrls ?? []), item.baseImageUrl || item.mockupUrl,
    item.baseLeftImageUrl, item.baseRightImageUrl, item.baseBackImageUrl || item.mockupBackUrl,
  ].map(resolveMediaUrl).filter(Boolean))).slice(0, 4);
  const src = photos[hover ?? 0] || photos[0] || resolveMediaUrl(item.imgUrl);

  return (
    <div className="pd-photo"
      onPointerMove={event => {
        if (event.pointerType === "touch" || photos.length < 2) return;
        const { left, width } = event.currentTarget.getBoundingClientRect();
        if (!width) return;
        const index = Math.floor((event.clientX - left) / width * photos.length);
        setHover(Math.max(0, Math.min(index, photos.length - 1)));
      }}
      onPointerLeave={() => setHover(null)}
      onPointerCancel={() => setHover(null)}
    >
      {src && <img src={src} loading={hover === null ? "lazy" : "eager"} alt="" />}
      {hover !== null && <div className="pd-photo-steps" aria-hidden="true">
        {photos.map((url, index) => <span key={url} data-active={index === hover} />)}
      </div>}
    </div>
  );
}
