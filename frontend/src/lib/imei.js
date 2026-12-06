// IMEI for mobile phone shops (Settings → Shop → Shop type → "Mobile phone shop — use IMEI").
// A phone is a serial product whose serial number is its IMEI 1; IMEI 2 is kept beside it on the server.
import { useStore } from './store';

/** The shop sells mobile phones: the IMEI boxes are on. */
export const imeiOn = (settings = useStore.getState().settings) => settings?.imei_on === 'true';
/** A product set to "IMEI (mobile)" (the server marks it in the product list). */
export const isImei = (p) => !!p && !!p.imei && !p.service && p.has_warranty && p.warranty_type === 'serial';

/** 15 digits whose last digit is the Luhn check digit. */
export function imeiValid(v) {
  const s = String(v || '');
  if (!/^\d{15}$/.test(s)) return false;
  let t = 0;
  for (let i = 0; i < 15; i++) { let d = Number(s[i]); if (i % 2) { d *= 2; if (d > 9) d -= 9; } t += d; }
  return t % 10 === 0;
}
/** Why an IMEI is not accepted (empty when it is fine). */
export function imeiProblem(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (/\D/.test(s)) return 'Digits only';
  if (s.length !== 15) return `An IMEI has 15 digits (this has ${s.length})`;
  return imeiValid(s) ? '' : 'Not a valid IMEI — check the last digit (a typing mistake?)';
}

/** "IMEI1 / IMEI2" when the phone has an IMEI 2 (map = { IMEI 1: IMEI 2 } from the server). */
export const imeiText = (serial, map) => (map && map[serial] ? `${serial} / ${map[serial]}` : String(serial || ''));
/** Several serials joined, each with its IMEI 2. */
export const serialsText = (serials, map, sep = ', ') =>
  (Array.isArray(serials) ? serials : String(serials || '').split(',')).map((x) => String(x).trim()).filter(Boolean).map((x) => imeiText(x, map)).join(sep);
/** Any of the serials has an IMEI 2. */
export const hasImei2 = (serials, map) => !!map && (Array.isArray(serials) ? serials : String(serials || '').split(',')).some((x) => map[String(x).trim()]);

/** Pasted text: one phone per line, "IMEI1 IMEI2" (any spaces, commas, tabs or slashes between them). */
export function parseImeiLines(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.split(/[\s,;/|]+/).map((x) => x.trim()).filter(Boolean))
    .filter((parts) => parts.length).map(([a, b = '']) => ({ a, b }));
}
/** "IMEI" when the serials are phones with an IMEI 2, else "S/N". */
export const snLabel = (serials, map) => (hasImei2(serials, map) ? 'IMEI' : 'S/N');
