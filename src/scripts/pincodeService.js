import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import  AppError  from "../utils/appError.js";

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
export function resolveOrderDistrict({pincode}) {
console.log('resolveOrderDistric function recieved this postalCode:',pincode);
  if (!pincode) {
    return null;
  }
  try {
    const match = lookupPincode(pincode);

    return {
      district: match?.district?.trim() || null,
      state: match?.state?.trim() || null,
    };
  } catch (error) {
    throw new AppError(`Pincode lookup Error: ${error.message}`, error.status || 500);
  }
}