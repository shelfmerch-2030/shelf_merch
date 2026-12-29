// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { OrderItemProduct } from "../model";
import { FulfillmentAssetStrip, type OrderItem } from "./fulfillment-parts";

afterEach(cleanup);

const frontUrl = "/uploads/polo-front.png";
const backUrl = "/uploads/polo-back.png";
const frontArt = "/uploads/logo.png";
const backArt = "/uploads/qr.png";
const box = { xPct: 25, yPct: 25, widthPct: 20, heightPct: 20 };
const product: OrderItemProduct = {
  _id: "polo",
  name: "Polo",
  maskImageUrl: frontUrl,
  maskBackImageUrl: backUrl,
  printAreas: [
    { key: "front", label: "Right chest", mockupImageUrl: frontUrl, box },
    { key: "front", label: "Left chest", mockupImageUrl: `https://cdn.example.test${frontUrl}`, box },
    { key: "back", label: "Back", widthIn: 6, heightIn: 8, box },
  ],
};
const placements: OrderItem["placements"] = [
  { key: "back", artworkUrl: backArt, widthIn: 3, heightIn: 4, leftIn: 1, topIn: 1 },
  { key: "front__1", artworkUrl: frontArt, printCxPct: 50, printCyPct: 50, printWPct: 65 },
];

function fixture(props: Partial<ComponentProps<typeof FulfillmentAssetStrip>> = {}) {
  return render(<FulfillmentAssetStrip
    mockup={frontUrl}
    artworkUrl=""
    baseImg=""
    maskUrl=""
    printAreas={product.printAreas!}
    placements={placements}
    product={product}
    {...props}
  />);
}

function openTile(label: string) {
  return screen.getByRole("button", { name: `Open ${label} full view` });
}

it("composites each artwork on its own view and opens the back reference", () => {
  fixture();
  const front = within(openTile("Logo / artwork: Left chest"));
  const back = within(openTile("Logo / artwork: Back"));
  expect(front.getByAltText("Front mockup")).toHaveAttribute("src", frontUrl);
  expect(front.getByAltText("Left chest artwork")).toHaveAttribute("src", frontArt);
  expect(front.queryByAltText("Back artwork")).toBeNull();
  expect(back.getByAltText("Back mockup")).toHaveAttribute("src", backUrl);
  expect(back.getByAltText("Back artwork")).toHaveAttribute("src", backArt);

  fireEvent.click(openTile("Reference mockup: Back"));
  expect(screen.getByRole("heading", { name: "Reference mockup: Back" })).toBeInTheDocument();
  expect(screen.getAllByAltText("Back artwork")).toHaveLength(3);
  expect(screen.getAllByAltText("Left chest artwork")).toHaveLength(2);
});

it("keeps the back composite visible when only the front has a saved mockup", () => {
  fixture({ designedMockupUrl: "/uploads/saved-front.png" });
  const front = within(openTile("Reference mockup"));
  const back = within(openTile("Reference mockup: Back"));
  expect(front.getByAltText("Front mockup")).toHaveAttribute("src", "/uploads/saved-front.png");
  expect(front.queryByAltText("Left chest artwork")).toBeNull();
  expect(back.getByAltText("Back artwork")).toHaveAttribute("src", backArt);
});

it("uses the saved back preview and downloads the original artwork from its tile", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Blob(["art"])));
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    fixture({ designedBackMockupUrl: "/uploads/saved-back.png" });
    const backTile = openTile("Logo / artwork: Back");
    expect(within(backTile).getByAltText("Back mockup")).toHaveAttribute("src", "/uploads/saved-back.png");
    fireEvent.click(backTile);
    const modal = screen.getByRole("heading", { name: "Logo / artwork: Back" }).closest<HTMLElement>(".card")!;
    fireEvent.click(within(modal).getByRole("button", { name: "Download" }));
    expect(fetchMock).toHaveBeenCalledWith(backArt, { credentials: "same-origin" });
    await vi.waitFor(() => expect(click).toHaveBeenCalledOnce());
  } finally {
    fetchMock.mockRestore();
    click.mockRestore();
  }
});
