import type { ReactNode } from "react";
import { KitPreviewDialog } from "@/features/kits/KitPreviewDialog";
import type { CatalogKitCard, CatalogKitsVm } from "../controllers/useCatalogKitsController";

export function CatalogKitPreview({ vm }: { vm: CatalogKitsVm }) {
  return <KitPreviewDialog open={Boolean(vm.kitPreview)} onOpenChange={vm.onPreviewOpenChange} data={vm.kitPreview} />;
}

export function CatalogKitsGrid({ vm, kit, children }: {
  vm: CatalogKitsVm; kit: CatalogKitCard; children: ReactNode;
}) {
  return <article>
    <button className="collection-kit" onClick={() => vm.onPreview(kit)}>{children}</button>
    <p>{kit.subtitle}</p>
    <div className="collection-actions">
      <button onClick={() => vm.onPreview(kit)}>Preview</button>
      {vm.canSendKits && <>
        <button disabled={vm.samplePending} onClick={() => void vm.onRequestSample(kit)}>Request a Sample</button>
        <button disabled={vm.sendPending} onClick={() => void vm.onSend(kit)}>Send</button>
      </>}
    </div>
  </article>;
}
