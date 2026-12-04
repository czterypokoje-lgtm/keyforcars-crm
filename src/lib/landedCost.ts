/*
 * Landed cost: a charge (freight, duty, a discount) spread over goods lines.
 * The same rule as kfc_allocate_charge in migration 0150, for the editor's
 * preview only; the database does the booking and its numbers are the truth.
 *
 *   weight  = the line's euro total ('value') or its quantity ('quantity');
 *             when every value is 0, quantity
 *   part    = round(total × weight / Σ weight, 4 decimals)
 *   the last line takes the remainder, so the parts add up to total exactly.
 */

export type ChargeBasis = 'value' | 'quantity' | 'none';

/** Postgres round(x, 4): half away from zero. */
const round4 = (value: number) => (Math.sign(value) * Math.round(Math.abs(value) * 10000)) / 10000;

/** Spread `total` (cents) over the weights, in order. */
export function allocateCharges(weights: number[], total: number): number[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (!weights.length || sum === 0) return weights.map(() => 0);
  let done = 0;
  return weights.map((weight, index) => {
    const part = index === weights.length - 1 ? round4(total - done) : round4((total * weight) / sum);
    done += part;
    return part;
  });
}

/** The weights for a basis, with the fall-back to quantity when every value is 0. */
export function chargeWeights(lines: { value: number; quantity: number }[], basis: 'value' | 'quantity'): number[] {
  const byQuantity = basis === 'quantity' || lines.every((line) => line.value === 0);
  return lines.map((line) => (byQuantity ? line.quantity : line.value));
}
