// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CatalogProductPage } from "../CatalogProductPage";

const products = ["Red Polo", "Blue Polo"].map((nm, i) => ({
  photoUrl: "/front.jpg", imageUrls: ["/front.jpg", "/detail.jpg", "/side.jpg", "/back.jpg"],
  id: String(i + 1), nm, description: nm + " in breathable cotton.", category: "Polo", price: "500", brand: "", sw: 0, g: "",
}));
vi.mock("@/hooks/useWorkspace", () => ({ useWorkspace: () => ({}) }));
vi.mock("@/services/api-bridge", () => ({
  refreshCatalogProducts: async () => ({ items: products, total: products.length }),
  fetchCatalogProduct: async (id: string) => products.find(p => p.id === id),
}));

it("shows public recommendations and tracks visits without workspace data", async () => {
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/apps/catalog/1"]}>
    <Routes><Route path="/apps/catalog/:id" element={<CatalogProductPage />} /></Routes>
  </MemoryRouter></QueryClientProvider>);
  const suggestions = await screen.findByRole("region", {name:"You May Also Like"});
  const printing = screen.getByRole("region", { name: "Printing areas" });
  expect(within(printing).getAllByRole("img")).toHaveLength(4);
  const description = screen.getByText("Red Polo in breathable cotton.");
  expect(description.closest('[role="tabpanel"]')?.getAttribute("data-state")).toBe("active");
  expect(description.closest(".pd-tab-panel")).toBeNull();
  expect(screen.getByRole("tab", { name: "Product Information", selected: true }).textContent).toBe("Product Information");
  for (const name of ["Key Features", "Size Guide", "File & Printing Guidelines", "Product Information"]) {
    const tab = screen.getByRole("tab", { name });
    fireEvent.mouseDown(tab, { button: 0 });
    expect(screen.getByRole("tabpanel", { name })).toBeTruthy();
  }
  expect(screen.getByText("Recently viewed products")).toBeTruthy();
  const photo = (await within(suggestions).findByRole("link", {name:"View Blue Polo"})).querySelector(".pd-photo")!;
  vi.spyOn(photo, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 0, 400, 400));
  for (const [index, src] of products[1].imageUrls.entries()) {
    fireEvent.pointerMove(photo, { pointerType:"mouse", clientX:150 + index * 100 });
    expect(photo.querySelector("img")?.src.endsWith(src)).toBe(true);
    expect(photo.querySelectorAll("span")[index].dataset.active).toBe("true");
  }
  fireEvent.pointerOut(photo);
  expect(photo.querySelector("img")?.src.endsWith("/front.jpg")).toBe(true);
  expect(photo.querySelector(".pd-photo-steps")).toBeNull();
  fireEvent.click(await within(suggestions).findByText("Blue Polo"));
  const history = await screen.findByRole("region", {name:"Recently viewed products"});
  expect(await within(history).findByText("Red Polo")).toBeTruthy();
  fireEvent.click(within(history).getByText("Clear history"));
  expect(within(history).queryByText("Red Polo")).toBeNull();
  cleanup();
  client.clear();
});
