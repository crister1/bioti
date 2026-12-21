-- Normalize legacy matrix/mode-scoped keys to the physical OB identity.
-- Legacy format: symbol|matrix|mode|direction|origin|ts|high|low
-- New format:    symbol|direction|origin|ts|high|low
-- Keep one claim per user when multiple legacy matrix/mode keys map to the same OB.
WITH normalized AS (
  SELECT
    id,
    user_id,
    concat_ws(
      '|',
      split_part(poi_key, '|', 1),
      split_part(poi_key, '|', 4),
      split_part(poi_key, '|', 5),
      split_part(poi_key, '|', 6),
      split_part(poi_key, '|', 7),
      split_part(poi_key, '|', 8)
    ) AS normalized_key
  FROM public.consumed_order_blocks
  WHERE array_length(string_to_array(poi_key, '|'), 1) = 8
),
ranked AS (
  SELECT id, user_id, normalized_key,
         row_number() OVER (PARTITION BY user_id, normalized_key ORDER BY consumed_at, id) AS rn
  FROM normalized
)
DELETE FROM public.consumed_order_blocks target
USING ranked
WHERE target.id = ranked.id AND ranked.rn > 1;

UPDATE public.consumed_order_blocks target
SET poi_key = normalized.normalized_key
FROM (
  SELECT id,
    concat_ws(
      '|',
      split_part(poi_key, '|', 1),
      split_part(poi_key, '|', 4),
      split_part(poi_key, '|', 5),
      split_part(poi_key, '|', 6),
      split_part(poi_key, '|', 7),
      split_part(poi_key, '|', 8)
    ) AS normalized_key
  FROM public.consumed_order_blocks
  WHERE array_length(string_to_array(poi_key, '|'), 1) = 8
) normalized
WHERE target.id = normalized.id;
