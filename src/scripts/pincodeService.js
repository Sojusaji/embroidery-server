import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Loaded once into memory at server startup for O(1) lookups
const pincodeFilePath = path.join(__dirname, "../data/pincodes.json");
const PINCODE_MAP = JSON.parse(fs.readFileSync(pincodeFilePath, "utf-8"));

/**
 * Look up district and state for a 6-digit Indian PIN code.
 * Returns null if invalid or not found.
 */
export function lookupPincode(pincode) {
  const cleanPin = String(pincode ?? "").trim();

  if (!/^[1-9][0-9]{5}$/.test(cleanPin)) {
    return null;
  }

  return PINCODE_MAP[cleanPin] ?? null;
}

/**
 * Resolve a clean district name for order analytics,
 * falling back to city if the PIN code is unmapped.
 */
export function resolveOrderDistrict(shippingAddress = {}) {
  const match = lookupPincode(shippingAddress.postalCode);

  if (match?.district) {
    return match.district;
  }

  const fallbackCity = String(shippingAddress.city ?? "").trim();
  return fallbackCity || "Unknown";
}