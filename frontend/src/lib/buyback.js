// Buy back → POS "Exchange": the Buy back page leaves { customer_id, no, label, amount, customer_name } here and
// opens the POS, which picks that customer and ticks "Use customer advance" (the buy back is their advance).
export const POS_BUYBACK_KEY = 'karvio_pos_buyback';
