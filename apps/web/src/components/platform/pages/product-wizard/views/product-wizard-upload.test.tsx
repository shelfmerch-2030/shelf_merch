// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MasterImageUpload } from "./product-wizard-upload";

afterEach(cleanup);

const props = {
  label: "Design & production mask (back)",
  hint: "Used for artwork and print areas",
  accept: "image/*",
  imageUrl: "/shopify-1.png",
  marketingImageUrls: ["/shopify-1.png", "/shopify-2.png"],
  onFile: vi.fn(),
};

it("lets admins choose a Shopify image separately from uploading a mask", () => {
  const onSelectMarketingImage = vi.fn();
  const { rerender } = render(<MasterImageUpload {...props} onSelectMarketingImage={onSelectMarketingImage} />);
  const choice = screen.getByRole("button", { name: "Use Shopify image 2 for Design & production mask (back)" });
  fireEvent.click(choice);
  expect(onSelectMarketingImage).toHaveBeenCalledWith("/shopify-2.png");
  expect(props.onFile).not.toHaveBeenCalled();
  rerender(<MasterImageUpload {...props} imageUrl="/shopify-2.png" onSelectMarketingImage={onSelectMarketingImage} />);
  expect(choice.getAttribute("aria-pressed")).toBe("true");
});

it("disables Shopify image choices while a mask is saving", () => {
  const onSelectMarketingImage = vi.fn();
  render(<MasterImageUpload {...props} disabled onSelectMarketingImage={onSelectMarketingImage} />);
  const choice = screen.getByRole("button", { name: "Use Shopify image 2 for Design & production mask (back)" });
  expect((choice as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(choice);
  expect(onSelectMarketingImage).not.toHaveBeenCalled();
});

it("keeps the file upload available when there are no Shopify images", () => {
  render(<MasterImageUpload {...props} marketingImageUrls={[]} onSelectMarketingImage={vi.fn()} />);
  expect(screen.queryByRole("group")).toBeNull();
  expect(screen.getByRole("button", { name: /Change file/ })).toBeTruthy();
});
