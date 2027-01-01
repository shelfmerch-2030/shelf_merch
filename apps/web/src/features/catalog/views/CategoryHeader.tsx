import { Link } from "react-router";
import { ChevronRight } from "lucide-react";

export function CategoryBreadcrumb({ title, home }: { title: string; home: string }) {
  return (
    <nav aria-label="Breadcrumb">
      <Link to={home} aria-label="Catalog">Home</Link>
      <ChevronRight size={15} />{title}
    </nav>
  );
}
