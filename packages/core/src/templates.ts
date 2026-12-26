/** Product catalogue Industry Templates: starter FieldDef[] sets that users apply and then customise freely. */
import type { FieldDef, ProductTemplate, ProductTemplateId } from "./contracts";

const f = (key: string, label: string, type: FieldDef["type"], extra: Partial<FieldDef> = {}): FieldDef => ({ key, label, type, ...extra });
const opts = (...pairs: [string, string][]) => pairs.map(([value, label]) => ({ value, label }));

/** Every template starts with these, so stock sync, search and the public feed always have a key and a name. */
const BASE: FieldDef[] = [
  f("sku", "SKU", "text", { required: true, max: 48 }),
  f("name", "Name", "text", { required: true, max: 120 }),
];
const tail: FieldDef[] = [
  f("image", "Image", "media"),
  f("featured", "Featured", "boolean", { default: false }),
];

export const PRODUCT_TEMPLATES: Record<ProductTemplateId, ProductTemplate> = {
  "tires-auto": {
    id: "tires-auto", name: "Tires & Auto", icon: "CircleDot",
    description: "Tyres, rims and parts with size, load and speed ratings, fitment and pattern.",
    fields: [...BASE, f("brand", "Brand", "text", { max: 64 }), f("pattern", "Pattern", "text", { max: 64 }), f("size", "Size", "text", { max: 32, placeholder: "205/55 R16" }),
      f("loadIndex", "Load index", "text", { max: 8 }), f("speedRating", "Speed rating", "text", { max: 4 }), f("fitment", "Fitment / OE", "textarea", { max: 400 }),
      f("price", "Price", "number", { min: 0 }), ...tail],
    sampleRecords: [{ sku: "PS71-2554520", name: "Ecsta PS71 255/45 R20", brand: "Kumho", pattern: "Ecsta PS71", size: "255/45 R20", loadIndex: "105", speedRating: "V", price: 2950000, featured: true }],
  },
  "coffee-beverages": {
    id: "coffee-beverages", name: "Coffee & Beverages", icon: "Coffee",
    description: "Beans, drinks and bundles with origin, roast, process, tasting notes and pack size.",
    fields: [...BASE, f("origin", "Origin", "text", { max: 80 }), f("roast", "Roast", "select", { options: opts(["light", "Light"], ["medium", "Medium"], ["dark", "Dark"]), default: "medium" }),
      f("process", "Process", "text", { max: 40 }), f("notes", "Tasting notes", "text", { max: 160 }), f("packSize", "Pack size", "text", { max: 24, placeholder: "250 g" }),
      f("price", "Price", "number", { min: 0 }), ...tail],
    sampleRecords: [{ sku: "KALA-01", name: "Kala Single-Origin 250 g", origin: "Gayo, Aceh", roast: "medium", process: "Washed", notes: "Cacao, brown sugar, citrus", packSize: "250 g", price: 145000, featured: true }],
  },
  "kitchen-appliances": {
    id: "kitchen-appliances", name: "Kitchen Appliances", icon: "CookingPot",
    description: "Appliances with model number, power, capacity, warranty and energy rating.",
    fields: [...BASE, f("model", "Model number", "text", { max: 48 }), f("powerW", "Power (W)", "number", { min: 0 }), f("capacity", "Capacity", "text", { max: 32 }),
      f("warrantyMonths", "Warranty (months)", "number", { min: 0, max: 120 }), f("energyRating", "Energy rating", "text", { max: 8 }), f("price", "Price", "number", { min: 0 }), ...tail],
    sampleRecords: [{ sku: "KA-AF55", name: "Air Fryer 5.5 L", model: "AF-55", powerW: 1700, capacity: "5.5 L", warrantyMonths: 24, energyRating: "A", price: 1290000 }],
  },
  "apparel-fashion": {
    id: "apparel-fashion", name: "Apparel & Fashion", icon: "Shirt",
    description: "Garments with sizes, colours, material, fit and care.",
    fields: [...BASE, f("sizes", "Sizes", "array", { max: 12, item: f("size", "Size", "text", { max: 8 }) }), f("colors", "Colours", "array", { max: 12, item: f("color", "Colour", "text", { max: 32 }) }),
      f("material", "Material", "text", { max: 120 }), f("fit", "Fit", "select", { options: opts(["regular", "Regular"], ["slim", "Slim"], ["relaxed", "Relaxed"]), default: "regular" }),
      f("care", "Care", "textarea", { max: 300 }), f("price", "Price", "number", { min: 0 }), ...tail],
    sampleRecords: [{ sku: "TGBTG-TEE-W", name: "Heavyweight Tee", sizes: ["S", "M", "L", "XL"], colors: ["White", "Black"], material: "240 gsm cotton", fit: "relaxed", price: 150000 }],
  },
  "electronics-hardware": {
    id: "electronics-hardware", name: "Electronics & Hardware", icon: "Cpu",
    description: "Devices and components with model, specs, connectivity, warranty and datasheet.",
    fields: [...BASE, f("brand", "Brand", "text", { max: 64 }), f("model", "Model", "text", { max: 64 }), f("connectivity", "Connectivity", "text", { max: 120 }),
      f("warrantyMonths", "Warranty (months)", "number", { min: 0, max: 120 }), f("datasheet", "Datasheet link", "url"), f("specs", "Specs (Markdown)", "markdown", { max: 8000 }),
      f("price", "Price", "number", { min: 0 }), ...tail],
    sampleRecords: [{ sku: "ESP32-S3-N16", name: "ESP32-S3 Dev Board 16 MB", brand: "Espressif", model: "ESP32-S3-DevKitC-1", connectivity: "Wi-Fi, BLE 5", warrantyMonths: 12, price: 185000 }],
  },
  "real-estate": {
    id: "real-estate", name: "Real Estate", icon: "Building2",
    description: "Listings with location, type, bedrooms, bathrooms, land and building area.",
    fields: [...BASE, f("listingType", "Listing type", "select", { options: opts(["sale", "For sale"], ["rent", "For rent"]), default: "sale" }), f("location", "Location", "text", { max: 120 }),
      f("bedrooms", "Bedrooms", "number", { min: 0, max: 50 }), f("bathrooms", "Bathrooms", "number", { min: 0, max: 50 }), f("landM2", "Land (m²)", "number", { min: 0 }),
      f("buildingM2", "Building (m²)", "number", { min: 0 }), f("price", "Price", "number", { min: 0 }), ...tail],
    sampleRecords: [{ sku: "PIK2-A12", name: "Canal-side house, PIK 2", listingType: "sale", location: "PIK 2, Jakarta", bedrooms: 4, bathrooms: 3, landM2: 160, buildingM2: 220, price: 6500000000 }],
  },
  "services-b2b": {
    id: "services-b2b", name: "Services (B2B)", icon: "Handshake",
    description: "Service packages with scope, delivery time, pricing model and deliverables.",
    fields: [...BASE, f("pricingModel", "Pricing model", "select", { options: opts(["fixed", "Fixed"], ["monthly", "Monthly retainer"], ["hourly", "Hourly"], ["quote", "On quote"]), default: "fixed" }),
      f("deliveryDays", "Delivery (days)", "number", { min: 0, max: 365 }), f("scope", "Scope", "textarea", { max: 800 }),
      f("deliverables", "Deliverables", "array", { max: 12, item: f("line", "Deliverable", "text", { max: 120 }) }), f("price", "Price", "number", { min: 0 }), ...tail],
    sampleRecords: [{ sku: "SVC-FLEET-AUDIT", name: "Fleet tyre audit", pricingModel: "fixed", deliveryDays: 5, scope: "On-site inspection of up to 40 vehicles.", deliverables: ["Condition report", "Replacement plan"], price: 7500000 }],
  },
  "blank-custom": {
    id: "blank-custom", name: "Blank / Custom", icon: "Box",
    description: "SKU, name, price and image only. Add the fields your products need.",
    fields: [...BASE, f("price", "Price", "number", { min: 0 }), f("summary", "Summary", "textarea", { max: 400 }), ...tail],
    sampleRecords: [{ sku: "ITEM-0001", name: "First item", price: 0 }],
  },
};

/**
 * Applies a template to an existing field set. `replace` returns the template's fields; `merge` keeps existing fields
 * (and their order) and appends template fields whose keys are new.
 */
export function applyTemplateFields(existing: FieldDef[], templateId: ProductTemplateId, strategy: "replace" | "merge"): FieldDef[] {
  const template = PRODUCT_TEMPLATES[templateId];
  if (strategy === "replace") return structuredClone(template.fields);
  const known = new Set(existing.map((field) => field.key));
  return [...structuredClone(existing), ...structuredClone(template.fields.filter((field) => !known.has(field.key)))].slice(0, 48);
}

/** Field keys removed by a schema change, so the admin can warn before records lose visible data. */
export function removedFieldKeys(before: FieldDef[], after: FieldDef[]): string[] {
  const next = new Set(after.map((field) => field.key));
  return before.map((field) => field.key).filter((key) => !next.has(key));
}
