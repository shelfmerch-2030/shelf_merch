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

it("shows the original artwork in the logo tiles and placements in the reference views", () => {
  fixture();
  const front = within(openTile("Logo / artwork: Left chest"));
  const back = within(openTile("Logo / artwork: Back"));
  expect(front.getByRole("img")).toHaveAttribute("src", frontArt);
  expect(back.getByRole("img")).toHaveAttribute("src", backArt);

  const frontReference = within(openTile("Reference mockup"));
  expect(frontReference.getByAltText("Front mockup")).toHaveAttribute("src", frontUrl);
  expect(frontReference.getByAltText("Left chest artwork")).toHaveAttribute("src", frontArt);
  const backReference = openTile("Reference mockup: Back");
  expect(within(backReference).getByAltText("Back mockup")).toHaveAttribute("src", backUrl);
  expect(within(backReference).getByAltText("Back artwork")).toHaveAttribute("src", backArt);

  fireEvent.click(backReference);
  expect(screen.getByRole("heading", { name: "Reference mockup: Back" })).toBeInTheDocument();
  expect(screen.getAllByAltText("Back artwork")).toHaveLength(2);
  expect(screen.getAllByAltText("Left chest artwork")).toHaveLength(1);
});

it("keeps the back composite visible when only the front has a saved mockup", () => {
  fixture({ designedMockupUrl: "/uploads/saved-front.png" });
  const front = within(openTile("Reference mockup"));
  const back = within(openTile("Reference mockup: Back"));
  expect(front.getByAltText("Front mockup")).toHaveAttribute("src", "/uploads/saved-front.png");
  expect(front.queryByAltText("Left chest artwork")).toBeNull();
  expect(back.getByAltText("Back artwork")).toHaveAttribute("src", backArt);
});

it("shows the exact client mockup with the original artwork and production placement", () => {
  const submitted = "https://cdn.client.example/customer-back.png";
  fixture({ clientMockup: { backUrl: submitted } });

  const tile = openTile("Client mockup: Back");
  expect(within(tile).getByRole("img")).toHaveAttribute("src", submitted);
  expect(within(openTile("Logo / artwork: Back")).getByRole("img")).toHaveAttribute("src", backArt);
  expect(within(openTile("Reference mockup: Back")).getByAltText("Back artwork")).toHaveAttribute("src", backArt);
  fireEvent.click(tile);
  expect(screen.getAllByAltText("Client mockup: Back").map((image) => image.getAttribute("src"))).toEqual([submitted, submitted]);
});

it("downloads the original artwork bytes from both the tile and lightbox", async () => {
  const originalArtwork = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(originalArtwork));
  const objectUrl = vi.spyOn(URL, "createObjectURL");
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  try {
    fixture({ designedBackMockupUrl: "/uploads/saved-back.png" });
    const backTile = openTile("Logo / artwork: Back");
    expect(within(backTile).getByRole("img")).toHaveAttribute("src", backArt);
    expect(within(openTile("Reference mockup: Back")).getByAltText("Back mockup"))
      .toHaveAttribute("src", "/uploads/saved-back.png");

    fireEvent.click(within(backTile.parentElement!).getByRole("button", { name: "Download" }));
    await vi.waitFor(() => expect(click).toHaveBeenCalledOnce());
    fireEvent.click(backTile);
    const modal = screen.getByRole("heading", { name: "Logo / artwork: Back" }).closest<HTMLElement>(".card")!;
    expect(within(modal).getByRole("img")).toHaveAttribute("src", backArt);
    fireEvent.click(within(modal).getByRole("button", { name: "Download" }));
    await vi.waitFor(() => expect(click).toHaveBeenCalledTimes(2));
    const originalRequest = [backArt, { credentials: "same-origin" }];
    expect(fetchMock.mock.calls).toEqual([originalRequest, originalRequest]);
    expect(objectUrl).toHaveBeenCalledTimes(2);
    for (const [downloaded] of objectUrl.mock.calls) {
      expect(downloaded).toMatchObject({ type: originalArtwork.type });
      expect(await (downloaded as Blob).arrayBuffer()).toEqual(await originalArtwork.arrayBuffer());
    }
  } finally {
    fetchMock.mockRestore();
    objectUrl.mockRestore();
    click.mockRestore();
  }
});
