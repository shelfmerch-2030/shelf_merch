import PDFDocument from "pdfkit";
import { createWriteStream, mkdirSync, readFileSync } from "node:fs";
import { finished } from "node:stream/promises";

const web = new URL("../apps/web/", import.meta.url);
const out = new URL(
  "../apps/api/src/modules/demoLeads/lookbooks/",
  import.meta.url,
);
mkdirSync(out, { recursive: true });
const books = JSON.parse(
  readFileSync(new URL("src/components/lookbooks.json", web), "utf8"),
);
for (const { id, title, idea, picks, category } of books) {
  const pdf = new PDFDocument({
    size: "A4",
    margin: 0,
    info: { Title: title, Author: "ShelfMerch" },
  });
  const stream = pdf.pipe(createWriteStream(new URL(id + ".pdf", out)));
  const blue = "#3155ff";
  pdf.rect(0, 0, 596, 842).fill("#f4f5ff");
  pdf
    .fillColor(blue)
    .font("Helvetica-Bold")
    .fontSize(20)
    .text("ShelfMerch", 36, 30);
  pdf
    .fontSize(11)
    .text("SWAG LOOKBOOK", 410, 35, { width: 148, align: "right" });
  pdf.save().roundedRect(36, 74, 523, 310, 18).clip();
  pdf.image(
    readFileSync(new URL("public/images/lookbooks/" + id + ".jpg", web)),
    36,
    74,
    { cover: [523, 310], align: "center", valign: "center" },
  );
  pdf.restore();
  pdf.fillColor("#121528").fontSize(36).text(title, 36, 414);
  pdf
    .font("Helvetica")
    .fontSize(16)
    .text(idea, 36, 470, { width: 520, lineGap: 5 });
  pdf
    .font("Helvetica-Bold")
    .fontSize(12)
    .fillColor(blue)
    .text("OUR PICKS", 36, 565);
  picks.forEach((item, i) => {
    const y = 598 + i * 36;
    pdf
      .fillColor(blue)
      .fontSize(13)
      .text("0" + (i + 1), 36, y);
    pdf
      .fillColor("#121528")
      .fontSize(17)
      .text(item, 76, y - 3);
  });
  pdf
    .font("Helvetica")
    .fontSize(13)
    .text(
      "Share your quantity, budget and delivery date with support@shelfmerch.com for a quote and a branding proof.",
      36,
      720,
      { width: 515, lineGap: 3 },
    );
  pdf
    .fillColor(blue)
    .font("Helvetica-Bold")
    .text("Explore " + category + " at ShelfMerch  >", 36, 782, {
      link: "https://shelfmerch.io/app/catalog/category/" + category,
    });
  pdf.end();
  await finished(stream);
}
