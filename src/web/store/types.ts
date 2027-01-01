/** Shapes returned by /api/store/* (see src/worker/routes/store.ts). Money is integer paise. */

export type PetType = "dog" | "cat" | "bird" | "fish" | "small_animal" | "all";
export type MedicineClass = "ordinary" | "otc" | "prescription" | "restricted" | "unclassified";

export interface StoreConfig {
  store: {
    name: string;
    tagline: string;
    phone: string;
    whatsapp_number: string;
    email: string;
    address: string;
    city: string;
    state: string;
    gstin: string;
    support_hours: string;
    drug_licence?: string;
  };
  policies: Record<string, string>;
  checkout: {
    cod_enabled: boolean;
    razorpay_enabled: boolean;
    pickup_enabled: boolean;
    pickup_address: string;
    max_qty_per_line: number;
  };
  razorpay_key_id: string | null;
  turnstile_site_key: string | null;
  policy_version: string;
  /** What the delivery zones offer, summed up (for the top bar). */
  delivery?: { zones: number; free_from_paise: number | null; free_everywhere_same: boolean; cod: "all" | "some" | "none" };
  /** Whether WhatsApp messages (order updates, reminders, sign-in codes) really go out. */
  whatsapp?: boolean;
  /** The coupon the owner chose to show on the home page, while it is active. */
  /** The coupon featured on the home page; `food_and_supplies`: it works on everything except medicines. */
  offer?: { code: string; name: string; type: "percent" | "fixed"; value: number; max_discount_paise: number | null; min_order_paise: number; food_and_supplies?: boolean } | null;
}

export interface Category {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  image_url: string | null;
  parent_id: number | null;
}

export interface ProductSummary {
  id: number;
  slug: string;
  name: string;
  brand: string | null;
  pet_type?: PetType;
  min_price_paise: number;
  in_stock: number;
  primary_image_url: string | null;
  medicine_class?: MedicineClass;
  mrp_paise?: number | null;
  category_slug?: string | null;
  category_name?: string | null;
  /** Pack size sold at the lowest price, e.g. "3 kg". */
  pack_title?: string | null;
  variant_count?: number;
  /** 1 to 5 units left across sizes (exact stock is never published). */
  few_left?: number | boolean;
}

export interface Page<T> {
  items: T[];
  page: number;
  limit: number;
  has_more: boolean;
}

export interface Facets {
  brands: { brand: string; n: number }[];
  pets: { pet_type: PetType; n: number }[];
  price: { min: number | null; max: number | null };
}

export interface Variant {
  id: number;
  sku: string;
  title: string;
  weight_grams: number | null;
  pack_size: number | null;
  mrp_paise: number;
  price_paise: number;
  expiry_date: string | null;
  in_stock: boolean;
  low_stock: boolean;
  expired: boolean;
  /** The shop's refill reminder timing for this pack, when reminders are on for it. */
  reminder?: { days: number; lead_days: number } | null;
}

export interface ProductDetail {
  id: number;
  slug: string;
  name: string;
  brand: string | null;
  pet_type: PetType;
  description: string | null;
  subtitle?: string | null;
  ingredients?: string | null;
  ingredients_note?: string | null;
  feeding_guide?: string | null;
  tags: string[];
  category: { name: string; slug: string } | null;
  medicine_class: MedicineClass;
  requires_prescription: boolean;
  storage_instructions: string | null;
  manufacturer?: string | null;
  tax_rate_bp: number;
  images: { url: string; alt: string | null; label?: string | null }[];
  variants: Variant[];
  related: ProductSummary[];
}

export interface PincodeResult {
  serviceable: boolean;
  zone?: {
    id: number;
    name: string;
    fee_paise: number;
    free_delivery_threshold_paise: number | null;
    min_order_paise: number;
    cod_available: boolean;
    estimated_window: string | null;
    delivery_notes: string | null;
  };
}

export interface QuoteLine {
  variant_id: number;
  product_id: number;
  product_name: string;
  product_slug: string;
  variant_title: string;
  sku: string;
  medicine_class: MedicineClass;
  tax_rate_bp: number;
  quantity: number;
  unit_mrp_paise: number;
  unit_price_paise: number;
  line_subtotal_paise: number;
  line_discount_paise: number;
  line_tax_paise: number;
  line_total_paise: number;
  image_url: string | null;
  error: string | null;
}

export interface Quote {
  lines: QuoteLine[];
  subtotal_paise: number;
  discount_paise: number;
  tax_paise: number;
  delivery_fee_paise: number;
  total_paise: number;
  discounts: { discount_id: number; code: string | null; name: string; amount_paise: number }[];
  coupon_error: string | null;
  gift: { variant_id: number; product_name: string; variant_title: string; image_url: string | null } | null;
  gift_next: { product_name: string; remaining_paise: number; min_order_paise: number } | null;
  delivery: {
    fulfillment: "delivery" | "pickup";
    serviceable: boolean | null;
    zone_id: number | null;
    zone_name: string | null;
    estimated_window: string | null;
    delivery_notes: string | null;
    free_delivery_threshold_paise: number | null;
    min_order_paise: number;
  };
  payment_options: { cod: boolean; razorpay: boolean };
  requires_rx_review: boolean;
  has_regulated_items: boolean;
  errors: string[];
  valid: boolean;
}

export interface RazorpayInit {
  key: string;
  amount: number;
  currency: "INR";
  order_id: string;
  name: string;
  description: string;
  prefill: { name?: string; contact?: string; email?: string };
  notes: Record<string, string>;
  expires_at: string | null;
}

export interface CheckoutResponse {
  order_number: string;
  status: string;
  total_paise: number;
  payment_method: "cod" | "razorpay";
  duplicate: boolean;
  payment: RazorpayInit | null;
  payment_error: string | null;
  order_url: string;
}

export interface OrderView {
  order_number: string;
  status: string;
  payment_method: string;
  payment_status: string;
  fulfillment_type: "delivery" | "pickup";
  subtotal_paise: number;
  discount_paise: number;
  tax_paise: number;
  delivery_fee_paise: number;
  total_paise: number;
  amount_paid_paise: number;
  customer_name: string;
  customer_phone: string;
  shipping_address: {
    name?: string;
    line1?: string;
    line2?: string | null;
    landmark?: string | null;
    city?: string;
    state?: string;
    pincode?: string;
  } | null;
  estimated_window: string | null;
  tracking_number: string | null;
  driver_name: string | null;
  rx_review_status: string | null;
  /** Number of prescription files already uploaded for this order. */
  prescriptions_uploaded?: number;
  placed_at: string | null;
  delivered_at: string | null;
  payment_expires_at: string | null;
  items: {
    product_name: string;
    variant_title: string;
    quantity: number;
    unit_price_paise: number;
    line_discount_paise: number;
    line_total_paise: number;
    medicine_class: MedicineClass;
    is_gift: number;
    /** The product's photo as it is now; null when it has none. */
    image_url: string | null;
  }[];
  history: { to_status: string; created_at: string }[];
}

export interface Consents {
  order_updates: boolean;
  reminders: boolean;
  marketing: boolean;
}

export interface MeResponse {
  customer: { name: string; phone: string } | null;
  orders?: {
    order_number: string;
    status: string;
    payment_method: string;
    payment_status: string;
    total_paise: number;
    placed_at: string | null;
    delivered_at: string | null;
    items_summary: string | null;
    order_url: string;
  }[];
  consents?: Consents;
}

export const PET_LABEL: Record<PetType, string> = {
  dog: "Dogs",
  cat: "Cats",
  bird: "Birds",
  fish: "Fish",
  small_animal: "Small pets",
  all: "All pets",
};

export const POLICY_TITLES: Record<string, string> = {
  privacy: "Privacy policy",
  terms: "Terms of sale",
  shipping: "Shipping & delivery",
  returns: "Returns & refunds",
  refund: "Refund policy",
};
