import { Navigate, useLocation } from "react-router";
import { catalogHomePath } from "./catalogPaths";

/** Preserve old bookmarks without adding an extra browser history entry. */
export function CatalogBrowsePage() {
  const { pathname, search, hash } = useLocation();
  return <Navigate replace to={{ pathname: catalogHomePath(pathname) + "/category/all-products", search, hash }} />;
}
