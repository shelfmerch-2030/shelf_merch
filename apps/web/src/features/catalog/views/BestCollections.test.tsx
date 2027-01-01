// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BestCollections } from "./BestCollections";
import { catalogCategorySlug } from "../types";

it("shows six collections and routes each label to its catalog category", () => {
  const names = ["Bottles", "Caps", "Hoodies & Sweatshirts", "Diaries", "Polo Shirts", "Key Chains"];
  const onSelect = vi.fn();
  const children = names.map(name => ({ name, slug: catalogCategorySlug(name) }));
  const products = names.map((name, index) => ({
    nm: name, childCategory: name, brand: "SHELF MERCH", photoUrl: "/uploads/" + index + ".jpg",
    price: "", sw: 0, g: "",
  }));
  const otherBrand = { ...products[0], brand: "Other", photoUrl: "/uploads/other.jpg" };
  render(<BestCollections products={[otherBrand, ...products]} nodes={[{ name: "Catalog", slug: "catalog", children }]} onSelect={onSelect} />);
  const tiles = screen.getAllByRole("button");
  expect(tiles.map(tile => tile.textContent)).toEqual(["Bottle", "Caps", "Hoodies", "Notebooks & Diaries", "Polo", "Keychain"]);
  tiles.forEach((tile, i) => {
    expect(tile.querySelector("img")?.src.endsWith(products[i].photoUrl)).toBe(true);
    fireEvent.click(tile);
  });
  expect(onSelect.mock.calls.map(([name]) => name)).toEqual(names);
  cleanup();
});

it("links to ShelfMerch card holders when diaries are another brand", () => {
  const onSelect = vi.fn();
  const products = ["Diaries", "Card Holders"].map((name, i) => ({
    nm: name, childCategory: name, brand: i ? "Shelf Merch" : "Printlu",
    photoUrl: "/uploads/" + i + ".jpg", price: "", g: "", sw: 0,
  }));
  const children = products.map(({ nm: name }) => ({ name, slug: catalogCategorySlug(name) }));
  render(<BestCollections products={products} nodes={[{ name: "Stationery", slug: "stationery", children }]} onSelect={onSelect} />);
  expect(screen.queryByText("Notebooks & Diaries")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Card Holders" }));
  expect(onSelect).toHaveBeenCalledWith("Card Holders");
  cleanup();
});
