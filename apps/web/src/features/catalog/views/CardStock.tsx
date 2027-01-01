import type { UiProduct } from "../model";
import "./card-stock.css";

export function inStock(product: UiProduct) {
  return product.variants?.some(variant => (variant.stock ?? 0) > 0) ?? false;
}

export function CardStock({ product }: { product: UiProduct }) {
  return inStock(product) ? <span className="catalog-card-stock">In stock</span> : null;
}
