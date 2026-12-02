-- Which brand format a content item follows (see src/brands/<brand>/formats.ts),
-- so performance can later be compared format by format.
alter table public.content_items add column brand_format text;
create index content_items_brand_format on public.content_items(brand_id, brand_format);
comment on column public.content_items.brand_format is
  'Brand-specific format id, e.g. story-carousel, news-set, single-question';
