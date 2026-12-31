import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Link, useLocation } from "react-router";
import { useCatalogCategoryTree } from "@/features/catalog/model";
import { FALLBACK_CATALOG_NODES, catalogCategorySlug, type CatalogCategoryNode } from "@/features/catalog/types";
import { browseCatalogEntries } from "@/features/catalog/views/catalog-navigation";
import "./catalog-dropdown.css";

function normalize(nodes: readonly { name: string; slug: string; children?: readonly unknown[] }[]): CatalogCategoryNode[] {
  return nodes.map((node) => ({ ...node, children: normalize((node.children ?? []) as Parameters<typeof normalize>[0]) }));
}

export function CatalogDropdown({ onNavigate }: { onNavigate: () => void }) {
  const { pathname } = useLocation();
  const home = pathname.startsWith("/apps/catalog") ? "/apps/catalog" : "/app/catalog";
  const catalogDestination = /^\/(?:app|apps)\/catalog(?:\/|$)/.test(pathname) ? `${home}/browse` : home;
  const [open, setOpen] = useState(false);
  const tree = useCatalogCategoryTree(open);
  const nodes = useMemo(() => tree.data?.length ? normalize(tree.data) : FALLBACK_CATALOG_NODES, [tree.data]);
  const categories = useMemo(() => browseCatalogEntries(nodes), [nodes]);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLAnchorElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const panelId = useId();

  function cancelClose() { clearTimeout(closeTimer.current); }
  function close() { cancelClose(); setOpen(false); }
  function navigate() { close(); onNavigate(); }

  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
      setOpen(false);
    };
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", outside);
    };
  }, [open]);

  const categoryPath = (name: string) => `${home}/category/${catalogCategorySlug(name)}`;

  return (
    <div ref={root} className="catalog-dropdown"
      onMouseEnter={() => { cancelClose(); if (window.matchMedia("(min-width: 861px)").matches) setOpen(true); }}
      onMouseLeave={() => { closeTimer.current = setTimeout(() => setOpen(false), 160); }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close(); }}>
      <div className="catalog-dropdown__trigger-row">
        <Link ref={trigger} className={`catalog-dropdown__trigger${open ? " is-open" : ""}`} to={catalogDestination}
          aria-expanded={open} aria-controls={panelId} onFocus={() => { cancelClose(); if (window.matchMedia("(min-width: 861px)").matches) setOpen(true); }}
          onKeyDown={(event) => { if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); } }} onClick={navigate}>Catalog</Link>
        <button className="catalog-dropdown__toggle" type="button" aria-label="Toggle catalog categories" aria-expanded={open} aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}><ChevronDown size={16} aria-hidden="true" /></button>
      </div>
      {open ? (
        <div className="catalog-dropdown__panel catalog-dropdown__panel--columns" id={panelId} onMouseEnter={cancelClose}>
          <nav className="catalog-dropdown__columns" aria-label="Catalog categories">
            {categories.map((category) => (
              <div key={category.name} className="catalog-dropdown__col">
                <Link className="catalog-dropdown__col-title" to={categoryPath(category.name)} onClick={navigate}>
                  {category.name}
                </Link>
                <div className="catalog-dropdown__col-links">
                  {(category.children ?? [])
                    .filter((child) => child.name !== "Others")
                    .map((child) => (
                      <Link key={child.name} to={categoryPath(child.name)} onClick={navigate}>
                        {child.name}
                      </Link>
                    ))}
                </div>
              </div>
            ))}
          </nav>
        </div>
      ) : null}
    </div>
  );
}
