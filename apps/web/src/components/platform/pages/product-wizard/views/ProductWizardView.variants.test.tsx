// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProductWizard } from "../ProductWizardPage";
import { addVariant, getPlatformProduct, listCategories, updateVariant, type PlatformProduct } from "../model";

vi.mock("../model", async (original) => ({
  ...await original<typeof import("../model")>(),
  getPlatformProduct: vi.fn(),
  listCategories: vi.fn().mockResolvedValue([]),
  addVariant: vi.fn(),
  updateVariant: vi.fn(),
}));
vi.mock("../../../PrintAreaEditor", () => ({ PrintAreaEditor: () => null }));

let saved: PlatformProduct;
beforeEach(() => {
  vi.mocked(listCategories).mockResolvedValue([]);
  saved = {
    _id: "polo", name: "Polo shirt", sku: "POLO", category: "Apparel", status: "draft",
    sellingPriceInr: 500, costPriceInr: 300, imageUrls: [], printAreas: [],
    variants: [
      { _id: "navy-m", sku: "POLO-NAVY-M", size: "M", color: "Navy Blue", colorHex: "#000080", stock: 100, enabled: true },
      { _id: "purple-xs", sku: "POLO-PURPLE-XS", size: "XS", color: "Purple", colorHex: "#800080", stock: 0, enabled: false, material: "Cotton", priceOverrideInr: 550 },
    ],
  };
  vi.mocked(getPlatformProduct).mockImplementation(async () => structuredClone(saved));
  vi.mocked(updateVariant).mockImplementation(async (_id, variantId, patch) => {
    saved.variants = saved.variants.map(row => row._id === variantId ? { ...row, ...patch } : row);
    return saved.variants;
  });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

async function openVariants() {
  render(<MemoryRouter initialEntries={["/platform/catalog/polo"]}>
    <Routes><Route path="/platform/catalog/:id" element={<ProductWizard />} /></Routes>
  </MemoryRouter>);
  await waitFor(() => expect((screen.getByRole("button", { name: "2. Variants" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "2. Variants" }));
  await screen.findByRole("button", { name: "Edit variant POLO-NAVY-M" });
}

it("edits an existing variant from its row and displays saved values without adding a new variant", async () => {
  await openVariants();
  fireEvent.click(screen.getByRole("button", { name: "Edit variant POLO-NAVY-M" }));
  const dialog = within(screen.getByRole("dialog", { name: "Edit variant" }));
  expect((dialog.getByLabelText("SKU") as HTMLInputElement).value).toBe("POLO-NAVY-M");
  expect((dialog.getByLabelText("Stock") as HTMLInputElement).value).toBe("100");
  dialog.getByLabelText("SKU").focus();
  fireEvent.change(dialog.getByLabelText("SKU"), { target: { value: "POLO-TEAL-L" } });
  expect(document.activeElement).toBe(dialog.getByLabelText("SKU"));
  fireEvent.change(dialog.getByLabelText("Size"), { target: { value: "L" } });
  fireEvent.change(dialog.getByLabelText("Color"), { target: { value: "Teal" } });
  fireEvent.change(dialog.getByLabelText("Hex"), { target: { value: "#008080" } });
  fireEvent.change(dialog.getByLabelText("Stock"), { target: { value: "250" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(updateVariant).toHaveBeenCalledWith("polo", "navy-m", { sku: "POLO-TEAL-L", size: "L", color: "Teal", colorHex: "#008080", stock: 250 });
  const row = screen.getByRole("button", { name: "Edit variant POLO-TEAL-L" }).closest("tr")!;
  expect(within(row).getByText("250")).toBeTruthy();
  expect(addVariant).not.toHaveBeenCalled();
});

it("allows editing disabled variants while retaining their status, material, and price", async () => {
  await openVariants();
  fireEvent.click(screen.getByRole("button", { name: "Edit variant POLO-PURPLE-XS" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Stock"), { target: { value: "12" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saved.variants[1]).toMatchObject({ stock: 12, enabled: false, material: "Cotton", priceOverrideInr: 550 });
  expect(updateVariant).toHaveBeenCalledWith("polo", "purple-xs", expect.not.objectContaining({ enabled: expect.anything() }));
});

it("cancels changes and reopens the saved variant", async () => {
  await openVariants();
  fireEvent.click(screen.getByRole("button", { name: "Edit variant POLO-NAVY-M" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("SKU"), { target: { value: "UNSAVED" } });
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(updateVariant).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Edit variant POLO-NAVY-M" }));
  expect((within(screen.getByRole("dialog")).getByLabelText("SKU") as HTMLInputElement).value).toBe("POLO-NAVY-M");
});

it("keeps entered values and reports API errors in the edit dialog", async () => {
  await openVariants();
  vi.mocked(updateVariant).mockRejectedValueOnce(new Error("Variant SKU already exists"));
  fireEvent.click(screen.getByRole("button", { name: "Edit variant POLO-NAVY-M" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("SKU"), { target: { value: "DUPLICATE" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  await dialog.findByText("Variant SKU already exists");
  expect((dialog.getByLabelText("SKU") as HTMLInputElement).value).toBe("DUPLICATE");
  expect(screen.getByRole("button", { name: "Edit variant POLO-NAVY-M" })).toBeTruthy();
});

it.each(["-1", "1.5"])("rejects invalid stock %s without sending an update", async stock => {
  await openVariants();
  fireEvent.click(screen.getByRole("button", { name: "Edit variant POLO-NAVY-M" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Stock"), { target: { value: stock } });
  fireEvent.submit(dialog.getByRole("button", { name: "Save changes" }).closest("form")!);
  await dialog.findByText("Stock must be a whole number of zero or more.");
  expect(updateVariant).not.toHaveBeenCalled();
});
