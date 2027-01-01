import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router";
import type { CatalogVm } from "../controllers/useCatalogController";
import { catalogHomePath } from "../catalogPaths";
import {
  ALL_PRODUCTS,
  CUSTOMISED_KITS_SUBCATEGORY,
  KITS_CATEGORY,
  PREDESIGNED_KITS_SUBCATEGORY,
  catalogCollectionName,
  productMatchesLevel,
  productMatchesSubcategory,
  type CatalogCategoryChild,
} from "../types";
import { CatalogProductListing } from "./CatalogProductListing";
import { useCatalogKitsController } from "../controllers/useCatalogKitsController";
import "./catalog-view.css";
import "./catalog-editorial.css";
import accessoriesImg from "../../../../assets/catalog/category-heroes/accessories-bystadium.png";
import apparelImg from "../../../../assets/catalog/category-heroes/apparel-bystadium.png";
import bagsImg from "../../../../assets/catalog/category-heroes/bags-bystadium.png";
import drinkwareImg from "../../../../assets/catalog/category-heroes/drinkware-bystadium.png";
import officeImg from "../../../../assets/catalog/category-heroes/office-supplies-bystadium.png";
import technologyImg from "../../../../assets/catalog/category-heroes/technology-bystadium.png";
import kitsImg from "../../../../assets/catalog-style-spotlight/kits.png";
import apparelEditorialHero from "../../../../assets/catalog/apparel-editorial/hero.png";
import stationeryHero from "../../../../assets/catalog/stationery-editorial/hero.png";
import drinkwareHero from "../../../../assets/catalog/drinkware-editorial/hero.png";
import bagsEditorialHero from "../../../../assets/catalog/bags-editorial/hero.png";
import travelEditorialHero from "../../../../assets/catalog/travel-editorial/hero.png";
import kitchenEditorialHero from "../../../../assets/catalog/kitchen-editorial/hero.png";
import appliancesEditorialHero from "../../../../assets/catalog/home-appliances-editorial/hero.png";
import electronicsEditorialHero from "../../../../assets/catalog/electronics-editorial/hero.png";

const CATEGORY_IMAGES: Record<string, string> = {
  Apparel: apparelImg,
  Accessories: accessoriesImg,
  Bags: bagsImg,
  Drinkware: drinkwareImg,
  Technology: technologyImg,
  "Office Supplies": officeImg,
  Kits: kitsImg,
};


/**
 * Sidebar shows Sub-Categories (leaves) when:
 * - URL lands on a Category that has children (Drinkware → Mugs, Tumblers, …), or
 * - Parent has a single Category that shares its name (Apparel → Apparel → T-Shirts, …).
 */
function resolveBrowseLevels(
  nodes: readonly CatalogCategoryChild[],
  parentName: string,
  focusCategory: string | null,
) {
  if (focusCategory) {
    const focusNode = nodes.find((node) => node.name === focusCategory);
    if (focusNode && (focusNode.children?.length ?? 0) > 0) {
      return {
        collapsed: true as const,
        categories: focusNode.children ?? [],
        categoryNodes: nodes,
        focusCategory,
      };
    }
  }

  const collapsed =
    nodes.length === 1 &&
    nodes[0]?.name === parentName &&
    (nodes[0].children?.length ?? 0) > 0;

  if (collapsed) {
    return {
      collapsed: true as const,
      categories: nodes[0].children ?? [],
      categoryNodes: nodes,
      focusCategory: null as string | null,
    };
  }
  return {
    collapsed: false as const,
    categories: nodes,
    categoryNodes: nodes,
    focusCategory: null as string | null,
  };
}

export function CatalogCategoryView(vm: CatalogVm) {
  const { pathname, search } = useLocation();
  const catalogHome = catalogHomePath(pathname);
  const parentName = vm.parent;
  const isKitsCategory = parentName === KITS_CATEGORY;

  const parentCategories = vm.categoriesByParent[parentName] ?? [];
  const levels = useMemo(
    () => resolveBrowseLevels(parentCategories, parentName, vm.category),
    [parentCategories, parentName, vm.category],
  );

  const displayName =
    levels.focusCategory ??
    vm.category ??
    parentName;
  const collectionName = catalogCollectionName(displayName);

  const heroImage = CATEGORY_IMAGES[displayName] ?? CATEGORY_IMAGES[parentName] ?? apparelImg;

  /**
   * URL may land on a Category (Drinkware / Stationery) or Sub-Category (Mugs / T-Shirts).
   * When the sidebar lists leaves, the selected sidebar item is the Sub-Category.
   */
  const urlCategory = levels.collapsed
    ? vm.subcategory ??
      (levels.focusCategory
        ? null
        : vm.category !== parentName
          ? vm.category
          : null)
    : vm.category;
  const urlSubcategory = levels.collapsed ? null : vm.subcategory;

  const [selectedCategory, setSelectedCategory] = useState<string | null>(() => urlCategory);
  const [selectedSubcategory, setSelectedSubcategory] = useState<string | null>(() => urlSubcategory);

  useEffect(() => {
    setSelectedCategory(urlCategory);
    setSelectedSubcategory(urlSubcategory);
  }, [urlCategory, urlSubcategory, parentName]);

  const kitsVm = useCatalogKitsController(isKitsCategory ? selectedCategory : null);

  function selectCategory(next: string | null) {
    setSelectedCategory(next);
    setSelectedSubcategory(null);
  }

  function selectSubcategory(next: string | null) {
    setSelectedSubcategory(next);
  }

  /** When browsing a Parent, selecting a Category with leaves drills the sidebar into those leaves. */
  const drilledCategoryNode = useMemo(() => {
    if (levels.collapsed || !selectedCategory) return null;
    const node = levels.categoryNodes.find((entry) => entry.name === selectedCategory);
    return node && (node.children?.length ?? 0) > 0 ? node : null;
  }, [levels.collapsed, levels.categoryNodes, selectedCategory]);

  const showingLeaves = levels.collapsed || Boolean(drilledCategoryNode);
  const leafScopeName = levels.focusCategory ?? drilledCategoryNode?.name ?? parentName;

  const sidebarCategories = useMemo(() => {
    if (isKitsCategory) {
      const defined = levels.categories.map((node) => node.name);
      return defined.filter((sub) => {
        if (sub === PREDESIGNED_KITS_SUBCATEGORY) {
          return (
            kitsVm.allKits.some((kit) => kit.kind === "pre-designed") ||
            vm.items.some((item) => productMatchesSubcategory(item, sub))
          );
        }
        if (sub === CUSTOMISED_KITS_SUBCATEGORY) {
          return (
            kitsVm.allKits.some((kit) => kit.kind === "customised") ||
            vm.items.some((item) => productMatchesSubcategory(item, sub))
          );
        }
        return false;
      });
    }

    const scopeCategory = levels.focusCategory ?? drilledCategoryNode?.name ?? null;

    if (showingLeaves) {
      const defined = levels.collapsed
        ? levels.categories.map((node) => node.name)
        : (drilledCategoryNode?.children ?? []).map((leaf) => leaf.name);
      const pool = scopeCategory
        ? vm.items.filter((item) => productMatchesLevel(item, "category", scopeCategory))
        : vm.items;
      const fromProducts = pool
        .map((item) => String(item.childCategory || item.subcategory || "").trim())
        .filter(Boolean);
      const merged = Array.from(new Set([...defined, ...fromProducts]));
      const withProducts = merged.filter((name) =>
        pool.some(
          (item) =>
            productMatchesLevel(item, "subcategory", name) ||
            productMatchesLevel(item, "category", name),
        ),
      );
      const withoutOthers = withProducts.filter((name) => name !== "Others");
      if (withProducts.includes("Others")) withoutOthers.push("Others");
      return withoutOthers;
    }

    const defined = levels.categories.map((node) => node.name);
    const fromProducts = vm.items
      .map((item) => String(item.subcategory || "").trim())
      .filter(Boolean);
    const merged = Array.from(new Set([...defined, ...fromProducts]));
    const withProducts = merged.filter((name) =>
      vm.items.some((item) => productMatchesLevel(item, "category", name)),
    );
    const withoutOthers = withProducts.filter((name) => name !== "Others");
    if (withProducts.includes("Others")) withoutOthers.push("Others");
    return withoutOthers;
  }, [
    levels,
    vm.items,
    isKitsCategory,
    kitsVm.allKits,
    showingLeaves,
    drilledCategoryNode,
  ]);

  const filteredItems = useMemo(() => {
    let items = vm.items;
    const scopeCategory = levels.focusCategory ?? drilledCategoryNode?.name ?? null;

    if (levels.collapsed) {
      if (scopeCategory) {
        items = items.filter((item) => productMatchesLevel(item, "category", scopeCategory));
      }
      if (selectedCategory) {
        items = items.filter(
          (item) =>
            productMatchesLevel(item, "subcategory", selectedCategory) ||
            productMatchesLevel(item, "category", selectedCategory),
        );
      }
      return items;
    }

    if (selectedCategory) {
      items = items.filter((item) => productMatchesLevel(item, "category", selectedCategory));
    }
    if (selectedSubcategory) {
      items = items.filter((item) => productMatchesLevel(item, "subcategory", selectedSubcategory));
    }
    return items;
  }, [
    vm.items,
    levels.collapsed,
    levels.focusCategory,
    drilledCategoryNode,
    selectedCategory,
    selectedSubcategory,
  ]);

  const tagsLabel = showingLeaves ? "Sub-categories" : "Categories";
  const filterLabel =
    (levels.collapsed ? selectedCategory : selectedSubcategory) ||
    levels.focusCategory ||
    drilledCategoryNode?.name ||
    selectedCategory ||
    null;
  const allTagsLabel = showingLeaves ? `All ${leafScopeName}` : `All ${parentName}`;
  const activeTag = showingLeaves
    ? levels.collapsed
      ? selectedCategory
      : selectedSubcategory
    : selectedCategory;

  const viewingType = Boolean(activeTag);
  const showHero = parentName !== ALL_PRODUCTS && !vm.subcategory && (!viewingType || activeTag === displayName);
  const collectionLanding = showHero;
  const isTravelOverview = displayName === "Travel Accessories" && collectionLanding;
  const isKitchenOverview = displayName === "Kitchenware" && collectionLanding;
  const isAppliancesOverview = displayName === "Home Appliances" && collectionLanding;
  const isElectronicsOverview = collectionName === "Electronics & Gadgets" && collectionLanding;
  const isApparelOverview = collectionName === "Apparel" && collectionLanding;
  const isStationeryOverview = collectionName === "Stationery" && collectionLanding;
  const isDrinkwareOverview = collectionName === "Drinkware" && collectionLanding;
  const isBagsOverview = collectionName === "Bags" && collectionLanding;
  const isEditorialOverview = isApparelOverview || isStationeryOverview || isDrinkwareOverview || isBagsOverview || isTravelOverview || isKitchenOverview || isAppliancesOverview || isElectronicsOverview;
  const editorialHero = isElectronicsOverview ? electronicsEditorialHero : isAppliancesOverview ? appliancesEditorialHero : isKitchenOverview ? kitchenEditorialHero : isTravelOverview ? travelEditorialHero : isBagsOverview ? bagsEditorialHero : isDrinkwareOverview ? drinkwareHero : isStationeryOverview ? stationeryHero : apparelEditorialHero;

  function selectTag(next: string | null) {
    if (levels.collapsed) {
      selectCategory(next);
      return;
    }
    if (drilledCategoryNode) {
      if (next === null) {
        // "All {Category}" — stay drilled into this Category, clear leaf filter.
        selectSubcategory(null);
        return;
      }
      selectSubcategory(next);
      return;
    }
    selectCategory(next);
  }

  const tagFilters =
    sidebarCategories.length > 0 ? (
      <nav className="sm-cat-page__tags" aria-label={tagsLabel}>
        {!levels.focusCategory && drilledCategoryNode ? (
          <button type="button" className="sm-cat-page__tag" onClick={() => selectCategory(null)}>
            All {parentName}
          </button>
        ) : null}
        <button
          type="button"
          className={`sm-cat-page__tag${!activeTag ? " sm-cat-page__tag--active" : ""}`}
          onClick={() => selectTag(null)}
        >
          {allTagsLabel}
        </button>
        {sidebarCategories.map((name) => (
          <button
            key={name}
            type="button"
            className={`sm-cat-page__tag${activeTag === name ? " sm-cat-page__tag--active" : ""}`}
            onClick={() => selectTag(name)}
          >
            {name}
          </button>
        ))}
      </nav>
    ) : null;

  const name = filterLabel ?? displayName;
  const title = /^(crew|round)[ -]neck$/i.test(name) ? "Round Neck" : name;
  return (
    <CatalogProductListing
      key={pathname + search}
      products={filteredItems}
      title={title}
      home={catalogHome}
      kitFilters={isKitsCategory ? tagFilters : null}
      kits={isKitsCategory ? kitsVm : undefined}
      loading={vm.isSkeleton}
      error={vm.errorMessage}
      banner={showHero ? (isEditorialOverview ? editorialHero : heroImage) : undefined}
    />
  );
}
