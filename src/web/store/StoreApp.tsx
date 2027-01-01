import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router";
import { Spinner } from "./components/bits";
import { CartDrawer } from "./components/CartDrawer";
import { Layout } from "./components/Layout";
import { VisitCounter } from "./components/VisitCounter";
import { CartProvider } from "./cart";
import { StoreDataProvider } from "./config";
import CartPage from "./pages/CartPage";
import Home from "./pages/Home";
import { ContactPage, NotFoundPage, PolicyPage } from "./pages/InfoPages";
import Listing from "./pages/Listing";
import ProductPage from "./pages/ProductPage";

// Less-visited / heavier pages load on demand.
const CheckoutPage = lazy(() => import("./pages/CheckoutPage"));
const OrderPage = lazy(() => import("./pages/OrderPage"));
const AccountPage = lazy(() => import("./pages/AccountPage"));
const PreferencesPage = lazy(() => import("./pages/PreferencesPage"));

export default function StoreApp() {
  return (
    <StoreDataProvider>
      <CartProvider>
        <VisitCounter />
        <Layout>
          <Suspense fallback={<Spinner />}>
            <Routes>
              <Route index element={<Home />} />
              <Route path="shop" element={<Listing mode="shop" />} />
              <Route path="c/:slug" element={<Listing mode="category" />} />
              <Route path="search" element={<Listing mode="search" />} />
              <Route path="offers" element={<Listing mode="offers" />} />
              <Route path="product/:slug" element={<ProductPage />} />
              {/* Older links (/p/slug) open the same product at its address. */}
              <Route path="p/:slug" element={<OldProductLink />} />
              <Route path="cart" element={<CartPage />} />
              <Route path="checkout" element={<CheckoutPage />} />
              <Route path="order/:number" element={<OrderPage />} />
              <Route path="account" element={<AccountPage />} />
              <Route path="preferences" element={<PreferencesPage />} />
              <Route path="policies/:slug" element={<PolicyPage />} />
              <Route path="contact" element={<ContactPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Suspense>
        </Layout>
        <CartDrawer />
      </CartProvider>
    </StoreDataProvider>
  );
}

/** An older product link (/p/slug): the same product at /product/slug, in place of this history entry. */
function OldProductLink() {
  const { slug = "" } = useParams();
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: `/product/${slug}`, search, hash }} replace />;
}
