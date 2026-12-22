/** The price of a stay in euros. `month` is the month of arrival, from 1 to 12. */
export function priceOfStay(nights, guests, month) {
  let rate = 80;
  if (guests > 2) rate += 15;
  if (month >= 6 && month <= 8) rate += 30;
  if (nights >= 7) rate -= 10;
  return nights * rate;
}

/** Four beds, and room for one pet. */
export function canStay(guests, pets) {
  return guests >= 1 && guests <= 4 && pets < 2;
}
