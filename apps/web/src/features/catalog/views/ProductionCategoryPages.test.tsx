// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flatCategories, flatProducts } from "../catalogPresentationTree.fixtures";
import { useCatalogController } from "../controllers/useCatalogController";
import { CatalogCategoryView } from "./CatalogCategoryView";

vi.mock("@/hooks/useWorkspace", () => ({ useWorkspace: () => ({ data: undefined }) }));
vi.mock("@/services/api-bridge", async (original) => ({
  ...await original<typeof import("@/services/api-bridge")>(),
  fetchPublicCatalogCategories: async () => flatCategories,
  refreshCatalogProducts: async () => ({ items: flatProducts, total: flatProducts.length }),
}));
vi.mock("../controllers/useCatalogKitsController", () => ({
  useCatalogKitsController: () => ({ allKits: [], kits: [], isLoading: false }),
}));
vi.mock("./CatalogKitsGrid", () => ({ CatalogKitsGrid: () => null }));

function Category() { return <CatalogCategoryView {...useCatalogController()} />; }
function open(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/app/catalog" element={<h1>Catalog landing</h1>} />
    <Route path="/app/catalog/category/:category" element={<Category />} />
  </Routes></MemoryRouter></QueryClientProvider>);
  return { ...result, client };
}
afterEach(cleanup);

describe("production category tree through the real controller", () => {
  it.each([
    ["apparel", "Apparel", "apparel-editorial", "Team Tee"],
    ["bags", "Bags", "bags-editorial", "Laptop Backpack"],
    ["drinkware", "Drinkware", "drinkware-editorial", "Ceramic Mug"],
    ["office", "Office", "stationery-editorial", "Linen Diary"],
    ["technology", "Technology", "electronics-editorial", "Wireless Dock"],
  ])("renders the designed %s banner with only that collection's products", async (slug, name, imageFolder, productName) => {
    const { container, client } = open(`/app/catalog/category/${slug}`);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(name));
    await waitFor(() => expect(container.querySelector('.sm-cat-page__hero-visual img')?.getAttribute('src')).toContain(imageFolder));
    const listing = await screen.findByRole("region", { name: `${name} products` });
    await waitFor(() => expect(within(listing).getByRole("status").textContent).toBe("1 product"));
    expect(within(listing).getByRole("link", { name: `View ${productName}` })).toBeTruthy();
    for (const other of flatProducts.filter((p) => p.nm !== productName)) {
      expect(within(listing).queryByRole("link", { name: `View ${other.nm}` })).toBeNull();
    }
    client.clear();
  });

  it("opens Diaries without duplicate navigation and returns to the catalog", async () => {
    const { client } = open("/app/catalog/category/diaries");
    expect(screen.queryByRole("navigation", { name: "Product types" })).toBeNull();
    const listing = await screen.findByRole("region", { name: "Diaries products" });
    expect(await within(listing).findByRole("link", { name: "View Linen Diary" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Catalog" }));
    await screen.findByRole("heading", { name: "Catalog landing" });
    client.clear();
  });
});

it("opens the Round Neck collection and switches layout and price filters", async () => {
  open("/app/catalog/category/crew-neck");
  expect(await screen.findByRole("heading", { name: "Round Neck" })).toBeTruthy();
  expect(await screen.findByText("Team Tee")).toBeTruthy();
  const sort = screen.getByRole("combobox", { name: "Sort by" });
  fireEvent.keyDown(sort, { key: "ArrowDown" });
  fireEvent.keyDown(screen.getByRole("option", { name: "Name: A\u2013Z" }), { key: "Enter" });
  expect(sort.textContent).toBe("Name: A\u2013Z");
  fireEvent.click(screen.getByRole("button", { name: "List view" }));
  expect(screen.getByRole("button", { name: "List view" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByText("Price"));
  fireEvent.change(screen.getByLabelText(/Min/), { target: { value: "999999" } });
  expect(screen.getByText("No products found")).toBeTruthy();
  fireEvent.click(screen.getByText("Clear filters"));
  expect(screen.getByText("Team Tee")).toBeTruthy();
});
