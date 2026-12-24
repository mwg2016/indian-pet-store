import { Navigate, useLocation } from "react-router";

/**
 * The design merges the cart into checkout (the "Your cart" receipt beside the form), so /cart —
 * older links, "Buy now", bookmarks — opens the same page with the cart, coupon and totals.
 */
export default function CartPage() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: "/checkout", search, hash }} replace />;
}
