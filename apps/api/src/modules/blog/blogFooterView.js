const sections = [
  [
    "Order",
    [
      ["All Products", "/apps/catalog"],
      ["Apparel", "/apps/catalog?category=Apparel"],
      ["Drinkware", "/apps/catalog?category=Drinkware"],
      ["Office Supplies", "/apps/catalog?category=Office%20Supplies"],
      ["Tech Accessories", "/apps/catalog?category=Technology"],
      ["Kits", "/apps/catalog"],
    ],
  ],
  [
    "Explore",
    [
      ["Swag Lookbooks", "/swag-catalogs"],
      ["Platform", "/platform"],
      ["Integrations", "/platform#connects"],
      ["Blog", "/blog"],
      ["Human Resources", "/resources/human-resources"],
      ["Sales &amp; Marketing", "/resources/sales"],
      ["Events", "/resources/events"],
    ],
  ],
  [
    "Connect",
    [
      ["About Us", "/about"],
      ["Contact Us", "/contact-us"],
      ["Careers", "/careers"],
      ["Documentation", "/docs/zoho-people"],
      ["support@shelfmerch.com", "mailto:support@shelfmerch.com"],
      ["+91 88872 22888", "tel:+918887222888"],
    ],
  ],
  [
    "Legal",
    [
      ["Terms of Service", "/legal/terms-of-service"],
      ["Privacy Policy", "/privacy"],
      ["Cookie preferences", "/privacy#cookie-preferences"],
    ],
  ],
];
const icon = (body, filled = false) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" width="16" height="16" fill="${filled ? "currentColor" : "none"}" stroke="${filled ? "none" : "currentColor"}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const socials = [
  [
    "Facebook",
    "https://www.facebook.com/people/Shelfmerch/100085365945333/",
    icon(
      '<path d="M14 8h3V4h-3c-2.8 0-5 2.2-5 5v2H6v4h3v7h4v-7h3.2L17 11h-4V9c0-.6.4-1 1-1Z"/>',
      true,
    ),
  ],
  [
    "Instagram",
    "https://www.instagram.com/shelfmerch/",
    icon(
      '<rect x="4" y="4" width="16" height="16" rx="5"/><circle cx="12" cy="12" r="3.5"/><circle cx="17.2" cy="6.8" r=".8" fill="currentColor" stroke="none"/>',
    ),
  ],
  [
    "LinkedIn",
    "https://in.linkedin.com/company/shelfmerch",
    icon(
      '<path d="M6.5 9H3.7v11h2.8V9ZM5.1 4C4.1 4 3.3 4.8 3.3 5.8S4.1 7.6 5.1 7.6 6.9 6.8 6.9 5.8 6.1 4 5.1 4ZM20.3 13.4c0-3.1-1.6-4.6-3.9-4.6-1.8 0-2.6 1-3.1 1.7V9H10.5c0 1.3 0 11 0 11h2.8v-6.1c.2-.7.8-1.6 1.9-1.6 1.3 0 2.3.9 2.3 2.8V20h2.8v-6.6Z"/>',
      true,
    ),
  ],
  [
    "YouTube",
    "https://www.youtube.com/@shelfmerch",
    icon(
      '<path d="M21.6 7.2a2.7 2.7 0 0 0-1.9-1.9C18 5 12 5 12 5s-6 0-7.7.3A2.7 2.7 0 0 0 2.4 7.2 28 28 0 0 0 2 12a28 28 0 0 0 .4 4.8 2.7 2.7 0 0 0 1.9 1.9C6 19 12 19 12 19s6 0 7.7-.3a2.7 2.7 0 0 0 1.9-1.9A28 28 0 0 0 22 12a28 28 0 0 0-.4-4.8ZM10 15.4V8.6L15.5 12 10 15.4Z"/>',
      true,
    ),
  ],
];

const links = (items) =>
  items
    .map(([label, href]) =>
      href ? `<a href="${href}">${label}</a>` : `<span>${label}</span>`,
    )
    .join("");

export function blogFooter() {
  return `<link rel="stylesheet" href="/shelf-footer.css"><footer class="smf">
<div class="smf-grid"><a href="/"><img src="/images/logo/shelfmerch-wordmark-white.png" alt="Shelf Merch" width="180" height="32"></a>
${sections.map(([title, items]) => `<nav aria-label="${title}"><h3>${title}</h3>${links(items)}${title === "Connect" ? "<small>Mon to Fri, 9 AM to 6 PM</small>" : ""}</nav>`).join("")}</div>
<div class="smf-grid smf-actions"><div class="smf-socials">${socials.map(([label, href, svg]) => `<a href="${href}" target="_blank" rel="noopener noreferrer" aria-label="Shelf Merch on ${label}">${svg}</a>`).join("")}</div><a class="smf-demo" href="/request-demo">Book a demo</a></div>
<p>&copy; ${new Date().getUTCFullYear()} ShelfMerch &middot; Chitlu Innovations Private Limited</p></footer>`;
}
