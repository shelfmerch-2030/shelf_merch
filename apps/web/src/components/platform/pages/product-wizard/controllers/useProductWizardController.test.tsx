// @vitest-environment happy-dom
import { type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { getPlatformProduct, setProductRoleImageByUrl, uploadProductImage, type PlatformProduct } from "../model";
import { useProductWizardController } from "./useProductWizardController";

vi.mock("../model", async (original) => ({
  ...await original<typeof import("../model")>(),
  getPlatformProduct: vi.fn(),
  listCategories: vi.fn().mockResolvedValue([]),
  setProductRoleImageByUrl: vi.fn(),
  uploadProductImage: vi.fn(),
  pngHasTransparency: vi.fn().mockResolvedValue(true),
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const product: PlatformProduct = {
  _id: "shirt", name: "Shirt", sku: "shirt", category: "Apparel", status: "draft",
  sellingPriceInr: 500, costPriceInr: 300, imageUrls: [], printAreas: [],
  maskImageUrl: "/front.png", maskBackImageUrl: "/back.png",
  maskLeftImageUrl: "/left.png", maskRightImageUrl: "/right.png",
  variants: [{ sku: "black-s", color: "Black", size: "S" }, { sku: "black-l", color: "Black", size: "L" }],
};

function wrapper({ children }: { children: ReactNode }) {
  return <MemoryRouter>{children}</MemoryRouter>;
}

it("keeps persisted PNG masks raw on every view for one colour with several sizes", async () => {
  vi.mocked(getPlatformProduct).mockResolvedValue(product);
  const { result } = renderHook(() => useProductWizardController("edit", "shirt"), { wrapper });
  await waitFor(() => expect(result.current.product?._id).toBe("shirt"));
  expect(result.current.activeMaskCanTint).toBe(false);
  expect(result.current.untintedMaskImageUrls).toEqual(["/front.png", "/back.png", "/left.png", "/right.png"]);
});

it("retains colour preview support for products with multiple catalog colours", async () => {
  vi.mocked(getPlatformProduct).mockResolvedValue({ ...product, variants: [
    ...product.variants, { sku: "blue-s", color: "Blue", size: "S" },
  ] });
  const { result } = renderHook(() => useProductWizardController("edit", "shirt"), { wrapper });
  await waitFor(() => expect(result.current.product?._id).toBe("shirt"));
  expect(result.current.activeMaskCanTint).toBe(true);
  expect(result.current.untintedMaskImageUrls).toEqual([]);
});

const shopifyImages = ["https://cdn.shopify.com/front.png", "https://cdn.shopify.com/side.png"];

it.each([
  ["front", "mask", "maskImageUrl"],
  ["back", "mask_back", "maskBackImageUrl"],
  ["left", "mask_left", "maskLeftImageUrl"],
  ["right", "mask_right", "maskRightImageUrl"],
] as const)("saves a Shopify image over an uploaded %s mask and restores it without tint after reload", async (view, role, field) => {
  let saved = { ...product, imageUrls: shopifyImages, variants: [{ sku: "black", color: "Black" }, { sku: "blue", color: "Blue" }] };
  vi.mocked(getPlatformProduct).mockImplementation(async () => saved);
  vi.mocked(setProductRoleImageByUrl).mockImplementation(async (_id, _role, url) => {
    saved = { ...saved, [field]: url };
    return { baseImageUrl: "", maskImageUrl: saved.maskImageUrl! };
  });
  const { result, unmount } = renderHook(() => useProductWizardController("edit", "shirt"), { wrapper });
  await waitFor(() => expect(result.current.product?._id).toBe("shirt"));
  act(() => result.current.onImageView(view));
  expect(result.current.activeMaskCanTint).toBe(true);

  await act(() => result.current.onSelectActiveMask(shopifyImages[1]));
  expect(setProductRoleImageByUrl).toHaveBeenCalledWith("shirt", role, shopifyImages[1]);
  expect(result.current.activeMaskUrl).toBe(shopifyImages[1]);
  expect(result.current.activeMaskCanTint).toBe(false);
  expect(result.current.printAreaImageViews).toContainEqual(expect.objectContaining({ key: view, url: shopifyImages[1] }));
  expect(result.current.product?.imageUrls).toEqual(shopifyImages);
  unmount();

  const reloaded = renderHook(() => useProductWizardController("edit", "shirt"), { wrapper });
  await waitFor(() => expect(reloaded.result.current.product?._id).toBe("shirt"));
  act(() => reloaded.result.current.onImageView(view));
  expect(reloaded.result.current.activeMaskUrl).toBe(shopifyImages[1]);
  expect(reloaded.result.current.activeMaskCanTint).toBe(false);
  expect(reloaded.result.current.untintedMaskImageUrls).toContain(shopifyImages[1]);
});

it("retains the current mask and reports a failed Shopify image save", async () => {
  vi.mocked(getPlatformProduct).mockResolvedValue({ ...product, imageUrls: shopifyImages });
  vi.mocked(setProductRoleImageByUrl).mockRejectedValueOnce(new Error("Image could not be saved"));
  const { result } = renderHook(() => useProductWizardController("edit", "shirt"), { wrapper });
  await waitFor(() => expect(result.current.product?._id).toBe("shirt"));
  await act(() => result.current.onSelectActiveMask(shopifyImages[1]));
  expect(result.current.error).toBe("Image could not be saved");
  expect(result.current.activeMaskUrl).toBe("/front.png");
  expect(result.current.busy).toBe(false);
});

it("allows an uploaded transparent mask to replace a chosen Shopify image", async () => {
  const saved = { ...product, imageUrls: shopifyImages, maskImageUrl: shopifyImages[1], variants: [{ sku: "black", color: "Black" }, { sku: "blue", color: "Blue" }] };
  vi.mocked(getPlatformProduct).mockResolvedValueOnce(saved).mockResolvedValue({ ...saved, maskImageUrl: "/new-mask.png" });
  vi.mocked(uploadProductImage).mockResolvedValue({ baseImageUrl: "", maskImageUrl: "/new-mask.png" });
  const { result } = renderHook(() => useProductWizardController("edit", "shirt"), { wrapper });
  await waitFor(() => expect(result.current.product?._id).toBe("shirt"));
  const file = new File(["mask"], "new-mask.png", { type: "image/png" });
  await act(() => result.current.onUploadActiveMask(file));
  expect(uploadProductImage).toHaveBeenCalledWith("shirt", file, "mask");
  expect(result.current.activeMaskUrl).toBe("/new-mask.png");
  expect(result.current.activeMaskCanTint).toBe(true);
});
