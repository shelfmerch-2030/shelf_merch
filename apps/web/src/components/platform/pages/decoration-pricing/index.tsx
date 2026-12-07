import { useDecorationPricingController } from "./controllers/useDecorationPricingController";
import { DecorationPricingView } from "./views/DecorationPricingView";

export function DecorationPricingPage() {
  const vm = useDecorationPricingController();
  return <DecorationPricingView {...vm} />;
}
